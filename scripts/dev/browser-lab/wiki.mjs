// A browser-only text reader. No guest cookies, arbitrary proxy targets or remote scripts.
const escape = str => str.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const valid = /^[\p{L}\p{N}_,()'’.-]{1,100}$/u;
function format(node,active=false) {
  if(node.nodeType===Node.TEXT_NODE) return active ? escape(node.data) : '';
  const tag=node.localName;
  if(['script','style','sup','table','figure','aside','nav','noscript','form','header','footer','svg','math'].includes(tag)) return '';
  const block=['p','h2','h3','li'].includes(tag);
  const body = Array.from(node.childNodes,child=>format(child,active || block)).join('');
  if(!body.trim()) return '';
  if(tag==='a') {
    const link=node.getAttribute('href')||'';
    if(link.startsWith('./')) {
      try {
        const title=decodeURIComponent(link.slice(2).split('#')[0]);
        if(valid.test(title) && !title.startsWith('.')) return '<a href="/wiki/'+encodeURIComponent(title)+'">'+body+'</a>';
      } catch {}
    }
  }
  return block || ['ul','ol','b','i','strong','em'].includes(tag) ? '<'+tag+'>'+body+'</'+tag+'>' : body;
}

export async function article(path) {
  const title=decodeURIComponent(path.slice('/wiki/'.length));
  if(!valid.test(title)||title.startsWith('.')) return {code:400};
  const encoded=encodeURIComponent(title);
  const response=await fetch('https://en.wikipedia.org/api/rest_v1/page/html/'+encoded,{
    credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000),
  });
  if(!response.ok) return {code:response.status};
  // Inert template avoids loading images, stylesheets or scripts from the article.
  const template=document.createElement('template');
  const source=await response.text();
  if(source.length>4000000) return {code:413};
  template.innerHTML=source;
  const body=format(template.content);
  if(!body) return {code:502};
  const name=escape(title.replaceAll('_',' '));
  const html='<!doctype html><html><head><meta charset="utf-8"><title>'+name+' | Wikipedia reader</title></head>'+
    '<body bgcolor="#fffdf5" text="#282421" link="#225899"><p><b>WIKIPEDIA</b> &nbsp; English · Text view · <a href="/wiki/Potato">Potato</a> · <a href="/wiki/Web_browser">Web browser</a></p>'+
    '<h1>'+name+'</h1><small>Adapted from Wikipedia contributors · en.wikipedia.org/wiki/'+encoded+' · CC BY-SA 4.0 · creativecommons.org/licenses/by-sa/4.0/</small><hr>'+body+'</body></html>';
  return {code:200,html};
}
