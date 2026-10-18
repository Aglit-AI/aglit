// Read-only, same-volume allocation attribution. Compile with the macOS SDK:
// clang++ -std=c++17 -O2 macos-allocation-census.cpp -o <outside-Git artifact>
// Usage: <binary> <absolute-scope> <seconds:1..900> <report-depth:0..8>
// No file contents, mutations, process termination, or cleanup admission.
// getattrlistbulk(2) packs attributes at four-byte boundaries; RETURNED_ATTRS
// and ERROR precede NAME regardless of their bitmap positions. See Apple's
// native getattrlistbulk/getattrlist manual pages and sys/attr.h.
#include <sys/attr.h>
#include <sys/stat.h>
#include <sys/resource.h>
#include <sys/vnode.h>
#include <fcntl.h>
#include <unistd.h>
#include <algorithm>
#include <chrono>
#include <csignal>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <stdexcept>
#include <sstream>
#include <string>
#include <unordered_set>
#include <vector>

using Clock = std::chrono::steady_clock;
struct Totals {
  uint64_t allocated=0, logical=0, files=0, directories=0, links=0;
  uint64_t privateSingleLinkBytes=0, privateUnknownFiles=0;
  Totals& operator+=(const Totals& x) {
    allocated+=x.allocated; logical+=x.logical; files+=x.files;
    directories+=x.directories; links+=x.links;
    privateSingleLinkBytes+=x.privateSingleLinkBytes;
    privateUnknownFiles+=x.privateUnknownFiles; return *this;
  }
};
struct Row { std::string path; Totals totals; bool complete=true; uint64_t cloneId=0; };
static Clock::time_point started;
static int secondsLimit, reportDepth;
static dev_t scopeDevice;
static uint64_t entries=0, errorCount=0, mounts=0, duplicates=0;
static bool exhausted=false;
static volatile sig_atomic_t stopSignal=0;
static std::unordered_set<uint64_t> directoriesSeen, hardlinksSeen;
static std::vector<Row> rows, largest, largestPrivate;
static std::vector<std::string> errors;
static void printRow(std::ostream& out,const Row& row);
static void stop(int signal) { stopSignal=signal; }
static std::string quote(const std::string& s) {
  std::string out="\"";
  const char* hex="0123456789abcdef";
  for (unsigned char c:s) {
    if(c=='"'||c=='\\') {out+='\\';out+=c;}
    else if(c<32) {out+="\\u00";out+=hex[c>>4];out+=hex[c&15];}
    else out+=c;
  }
  return out+'"';
}
static void error(const std::string& path, const std::string& reason) {
  ++errorCount; if(errors.size()<20) errors.push_back(path+": "+reason);
}
static bool budget() {
  if(stopSignal || entries>=20000000 || directoriesSeen.size()>=1000000 ||
     std::chrono::duration<double>(Clock::now()-started).count()>=secondsLimit)
    exhausted=true;
  return !exhausted;
}
template<class T> static T take(const char*& p,const char* end) {
  if(end-p<static_cast<ptrdiff_t>(sizeof(T))) throw std::runtime_error("short attribute record");
  T value;std::memcpy(&value,p,sizeof(T));p+=sizeof(T);return value;
}
static void remember(const std::string& path, const Totals& totals,uint64_t cloneId) {
  largest.push_back({path,totals,true,cloneId});
  std::sort(largest.begin(),largest.end(),[](const Row& a,const Row& b){return a.totals.allocated>b.totals.allocated;});
  if(largest.size()>32) largest.resize(32);
  if(totals.privateSingleLinkBytes>=1024*1024) {
    largestPrivate.push_back({path,totals,true,cloneId});
    std::sort(largestPrivate.begin(),largestPrivate.end(),[](const Row& a,const Row& b){return a.totals.privateSingleLinkBytes>b.totals.privateSingleLinkBytes;});
    if(largestPrivate.size()>32) largestPrivate.resize(32);
  }
}
static Totals walk(int fd,const std::string& path,int depth) {
  const uint64_t errorsBefore=errorCount;
  Totals total;struct stat st;
  auto checkpoint=[&]() {
    if(depth<=reportDepth) {
      Row row{path,total,!exhausted&&!stopSignal&&errorCount==errorsBefore,0};
      rows.push_back(row);
      std::ostringstream event;event<<"{\"event\":\"allocation-scope\",\"row\":";
      printRow(event,row);event<<"}\n";std::cerr<<event.str();
    }
    return total;
  };
  if(fstat(fd,&st)<0){error(path,"directory stat failed");return checkpoint();}
  if(st.st_dev!=scopeDevice){++mounts;return total;}
  if(!directoriesSeen.insert(st.st_ino).second){++duplicates;return total;}
  total.allocated=uint64_t(st.st_blocks)*512;total.directories=1;
  if(depth>256){error(path,"directory depth exceeded");return checkpoint();}
  struct attrlist attrs={};attrs.bitmapcount=ATTR_BIT_MAP_COUNT;
  attrs.commonattr=ATTR_CMN_RETURNED_ATTRS|ATTR_CMN_ERROR|ATTR_CMN_NAME|ATTR_CMN_OBJTYPE|ATTR_CMN_FILEID;
  attrs.fileattr=ATTR_FILE_LINKCOUNT|ATTR_FILE_ALLOCSIZE|ATTR_FILE_DATALENGTH;
  attrs.forkattr=ATTR_CMNEXT_PRIVATESIZE|ATTR_CMNEXT_CLONEID;
  // Each recursive frame owns its buffer; the child cannot invalidate names.
  std::vector<char> buffer(64*1024);
  while(budget()) {
    int count=getattrlistbulk(fd,&attrs,buffer.data(),buffer.size(),FSOPT_PACK_INVAL_ATTRS|FSOPT_ATTR_CMN_EXTENDED);
    if(count<0){
      if(stopSignal){exhausted=true;break;}
      error(path,"getattrlistbulk failed: "+std::to_string(errno));break;
    }
    if(!count) break;
    const char* record=buffer.data();const char* limit=record+buffer.size();
    for(int i=0;i<count && budget();++i) {
      try {
        const char* field=record;
        auto length=take<uint32_t>(field,limit);
        if(length<48 || length>size_t(limit-record) || length%4)
          throw std::runtime_error("invalid attribute record length");
        const char* end=record+length;
        auto returned=take<attribute_set_t>(field,end);
        auto entryError=take<uint32_t>(field,end);
        const char* nameField=field;auto name=take<attrreference_t>(field,end);
        auto type=take<fsobj_type_t>(field,end);
        auto inode=take<uint64_t>(field,end);
        uint32_t links=0;off_t allocated=0,logical=0,privateBytes=0;uint64_t cloneId=0;
        // File attribute groups are not packed for directories, even with
        // PACK_INVAL_ATTRS. Their shape is selected by the common object type.
        if(type==VREG) {
          links=take<uint32_t>(field,end);
          allocated=take<off_t>(field,end);
          logical=take<off_t>(field,end);
          privateBytes=take<off_t>(field,end);
          cloneId=take<uint64_t>(field,end);
        }
        // Validate offsets as integers before forming an in-buffer pointer.
        int64_t offset=(nameField-record)+int64_t(name.attr_dataoffset);
        if(!(returned.commonattr&ATTR_CMN_NAME) || offset<field-record || !name.attr_length ||
           uint64_t(offset)+name.attr_length>length)
          throw std::runtime_error("invalid entry name reference");
        const char* text=record+offset;
        if(text[name.attr_length-1]!='\0' || std::memchr(text,'\0',name.attr_length-1))
          throw std::runtime_error("invalid entry name terminator");
        std::string nameString(text,name.attr_length-1);
        if(nameString.empty()||nameString=="."||nameString==".."||nameString.find('/')!=std::string::npos)
          throw std::runtime_error("invalid entry component");
        std::string child=path+"/"+nameString;
        record=end;++entries;
        if(entryError){error(child,"native entry error: "+std::to_string(entryError));continue;}
        if(!(returned.commonattr&ATTR_CMN_OBJTYPE) || !(returned.commonattr&ATTR_CMN_FILEID)) {
          error(child,"missing native identity/type");continue;
        }
        if(type==VDIR) {
          int childFd=openat(fd,nameString.c_str(),O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
          if(childFd<0){error(child,"directory open failed: "+std::to_string(errno));continue;}
          total+=walk(childFd,child,depth+1);close(childFd);
        } else {
          Totals value;
          if(type==VREG) {
            if((returned.fileattr&attrs.fileattr)!=attrs.fileattr || !links || allocated<0 || logical<0) {
              error(child,"missing native file sizes/link count");continue;
            }
            if(links>1 && !hardlinksSeen.insert(inode).second){++duplicates;continue;}
            value.allocated=allocated;value.logical=logical;value.files=1;
            // This is an instantaneous per-file native figure, not permission
            // to delete. Multiple hard links and missing attributes are unknown.
            if(links==1 && (returned.forkattr&ATTR_CMNEXT_PRIVATESIZE) && privateBytes>=0)
              value.privateSingleLinkBytes=privateBytes;
            else value.privateUnknownFiles=1;
            if(value.allocated>=1024*1024) remember(child,value,(returned.forkattr&ATTR_CMNEXT_CLONEID)?cloneId:0);
          } else {
            struct stat other;
            if(fstatat(fd,nameString.c_str(),&other,AT_SYMLINK_NOFOLLOW)<0){error(child,"link/special stat failed");continue;}
            if(other.st_dev!=scopeDevice){++mounts;continue;}
            value.allocated=uint64_t(other.st_blocks)*512;value.logical=other.st_size;
            value.links=1;
          }
          total+=value;
        }
      } catch(const std::exception& ex) {error(path,ex.what());return checkpoint();}
    }
  }
  return checkpoint();
}
static void printRow(std::ostream& out,const Row& row) {
    const auto& t=row.totals;
    out<<"{\"path\":"<<quote(row.path)<<",\"allocatedBytesNonexclusive\":"<<t.allocated
      <<",\"logicalBytes\":"<<t.logical<<",\"files\":"<<t.files<<",\"directories\":"<<t.directories<<",\"linksAndSpecial\":"<<t.links
      <<",\"privateBytesForSingleLinkFiles\":"<<t.privateSingleLinkBytes<<",\"privateAccountingUnknownFiles\":"<<t.privateUnknownFiles
      <<",\"completeForScope\":"<<(row.complete?"true":"false");
    if(row.cloneId)out<<",\"cloneId\":"<<quote(std::to_string(row.cloneId));
    out<<'}';
}
static void printRows(const std::vector<Row>& values) {
  bool first=true;std::cout<<'[';
  for(const auto& row:values) {
    if(!first)std::cout<<',';first=false;
    printRow(std::cout,row);
  }
  std::cout<<']';
}
int main(int argc,char** argv) {
  try {
    // Revoke only this process's inherited Darwin I/O background role. CPU
    // nice remains unchanged; spawning a separate taskpolicy child can stall
    // before a caller's subprocess timeout even begins.
    errno=0;int niceBefore=getpriority(PRIO_PROCESS,0);
    if(errno || setpriority(PRIO_DARWIN_PROCESS,0,0))throw std::runtime_error("cannot clear own Darwin background role");
    errno=0;int niceAfter=getpriority(PRIO_PROCESS,0);
    if(errno || niceAfter!=niceBefore)throw std::runtime_error("CPU nice changed");
    if(argc!=4 || argv[1][0]!='/') throw std::runtime_error("expected absolute scope, seconds1..900, depth0..8");
    size_t end=0;secondsLimit=std::stoi(argv[2],&end);if(end!=std::strlen(argv[2]))throw std::runtime_error("invalid seconds");
    reportDepth=std::stoi(argv[3],&end);if(end!=std::strlen(argv[3]))throw std::runtime_error("invalid report depth");
    if(secondsLimit<1||secondsLimit>900||reportDepth<0||reportDepth>8)throw std::runtime_error("invalid budget");
    struct sigaction action={};action.sa_handler=stop;sigemptyset(&action.sa_mask);
    if(sigaction(SIGTERM,&action,nullptr)||sigaction(SIGINT,&action,nullptr))throw std::runtime_error("cannot install owned interruption handler");
    std::string path=argv[1];while(path.size()>1&&path.back()=='/')path.pop_back();
    int fd=open(path.c_str(),O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    if(fd<0)throw std::runtime_error("cannot open scope");
    struct stat st;if(fstat(fd,&st)<0){close(fd);throw std::runtime_error("cannot stat scope");}scopeDevice=st.st_dev;
    started=Clock::now();
    std::cerr<<"{\"event\":\"allocation-start\",\"pid\":"<<getpid()<<",\"scope\":"<<quote(path)<<"}\n";
    walk(fd,path,0);close(fd);
    std::sort(rows.begin(),rows.end(),[](const Row& a,const Row& b){return a.totals.allocated>b.totals.allocated;});
    std::cout<<"{\"status\":"<<quote(stopSignal?"partial-interrupted":(exhausted?"partial-budget":(errorCount?"partial-native-error":"complete")))
      <<",\"scope\":"<<quote(path)<<",\"scopeDevice\":"<<scopeDevice<<",\"elapsedSeconds\":"
      <<std::chrono::duration<double>(Clock::now()-started).count()<<",\"entries\":"<<entries
      <<",\"skippedOtherVolume\":"<<mounts<<",\"duplicateInodes\":"<<duplicates<<",\"stopSignal\":"<<stopSignal<<",\"errorCount\":"<<errorCount<<",\"errors\":[";
    for(size_t i=0;i<errors.size();++i){if(i)std::cout<<',';std::cout<<quote(errors[i]);}
    std::cout<<"],\"rows\":";printRows(rows);std::cout<<",\"largestFiles\":";printRows(largest);
    std::cout<<",\"largestPrivateFiles\":";printRows(largestPrivate);std::cout<<"}\n";
    return exhausted||errorCount?2:0;
  } catch(const std::exception& ex) {std::cerr<<ex.what()<<'\n';return 1;}
}
