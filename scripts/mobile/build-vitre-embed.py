#!/usr/bin/env python3
"""Build Vitre's in-process MCP server with its iOS or Android WebView controller."""
import argparse
import json
import pathlib
import shutil
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
REVISION = "ab7a25ba1811cd2f7abb0cb9bf8eb317d5a71ef1"
parser = argparse.ArgumentParser()
parser.add_argument("--build-dir", type=pathlib.Path, required=True)
parser.add_argument("--device", action="store_true")
parser.add_argument("--prepare-only", action="store_true")
parser.add_argument("--android", action="store_true", help="Build the Android WebView MCP adapter AAR")
args = parser.parse_args()
build = args.build_dir.resolve()
if build == ROOT or ROOT in build.parents:
    parser.error("Use an owned build directory outside the source checkout")
build.mkdir(parents=True, exist_ok=True)
if args.android:
    # The app and a native preparation run may request the same runner cache.
    import fcntl
    preparation_lock = (build / "prepare.lock").open("w")
    fcntl.flock(preparation_lock, fcntl.LOCK_EX)
upstream = build / "vitre"
if not upstream.exists():
    subprocess.run(["git", "clone", "https://github.com/ggoggam/vitre.git", str(upstream)], check=True)
head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=upstream, text=True).strip()
if head != REVISION:
    if subprocess.check_output(["git", "status", "--porcelain"], cwd=upstream).strip():
        raise SystemExit("Preserve existing Vitre changes; choose a new build directory")
    subprocess.run(["git", "fetch", "origin", REVISION], cwd=upstream, check=True)
    subprocess.run(["git", "checkout", "--detach", REVISION], cwd=upstream, check=True)
project = build / "aglit-vitre-embed"
project.mkdir(exist_ok=True)
# A native select has a focus baseline and commits on blur on some form frameworks.
# Adapt only the pinned generated core copy; never alter the upstream checkout.
input_path = pathlib.Path("dev/ggoggam/vitre/core/workflow/InputJs.kt")
input_source = upstream / "vitre-core/src/commonMain/kotlin" / input_path
input_blob = subprocess.check_output(["git", "hash-object", str(input_source)], text=True).strip()
if input_blob != "340ae3f7d41967e32d92825735158b56cfad27c7":
    raise SystemExit("Pinned Vitre InputJs changed; review the select focus adapter before rebuilding")
core = project / "core-common"
if core.is_symlink():
    raise SystemExit("Generated Vitre core directory must not be a symlink")
if core.exists():
    shutil.rmtree(core)
shutil.copytree(upstream / "vitre-core/src/commonMain/kotlin", core)
generated_input = core / input_path
source = generated_input.read_text()
# WebKit can commit activeElement without emitting focus/blur for an unfocused
# WebView. Observe native events and supply only missing events for real DOM
# focus transitions; never invent focus on a nonfocusable target.
focus_helper = """function vfocus(el,on){
var d=el.ownerDocument,old=d.activeElement,types=['focus','focusin','blur','focusout'];
var nodes=old&&old!==el?[old,el]:[el],seen=[];
function mark(e){if(e.target===el||e.target===old)seen.push([e.target,e.type]);}
function fire(node,type,related){
if(!node||node===d.body||node===d.documentElement)return;
if(seen.some(function(event){return event[0]===node&&event[1]===type;}))return;
node.dispatchEvent(new FocusEvent(type,{bubbles:type==='focusin'||type==='focusout',composed:true,relatedTarget:related===node?null:related}));
}
nodes.forEach(function(node){types.forEach(function(type){node.addEventListener(type,mark,true);});});
try{
if(on){
if(el.focus)el.focus();
if(d.activeElement===el&&old!==el){fire(old,'blur',el);fire(old,'focusout',el);if(d.activeElement===el){fire(el,'focus',old);if(d.activeElement===el)fire(el,'focusin',old);}}
}else{
if(el.blur)el.blur();
if(old===el&&d.activeElement!==el){fire(el,'blur',d.activeElement);fire(el,'focusout',d.activeElement);}
}
}finally{nodes.forEach(function(node){types.forEach(function(type){node.removeEventListener(type,mark,true);});});}
}"""
focus_helper = " ".join(focus_helper.splitlines())
helper_anchor = '    private const val PICK_OPTION =\n'
if source.count(helper_anchor) != 1:
    raise SystemExit("Pinned Vitre focus helper anchor changed")
source = source.replace(helper_anchor, helper_anchor + "        " + json.dumps(focus_helper) + " +\n")
fill_before = '''            "if(el.focus)el.focus();" +
            "nset(el,T);"'''
fill_after = '''            "vfocus(el,true);" +
            "if(!el.isConnected)return 'missing';if(el.disabled)return 'disabled';" +
            "nset(el,T);"'''
if source.count(fill_before) != 1:
    raise SystemExit("Pinned Vitre text focus adapter anchor changed")
source = source.replace(fill_before, fill_after)
select_before = '''            "el.selectedIndex=i;" +
            "el.dispatchEvent(new Event('input',{bubbles:true}));" +
            "el.dispatchEvent(new Event('change',{bubbles:true}));" +
            "return 'ok';}"'''
select_after = '''            "vfocus(el,true);" +
            "if(!el.isConnected)return 'missing';if(el.disabled)return 'disabled';" +
            "if(el.options[i]!==os[i]||(os[i].value!==W&&vlabel(os[i])!==W))return 'options-changed-during-focus';" +
            "el.selectedIndex=i;" +
            "el.dispatchEvent(new Event('input',{bubbles:true}));" +
            "el.dispatchEvent(new Event('change',{bubbles:true}));" +
            "vfocus(el,false);" +
            "return 'ok';}"'''
if source.count(select_before) != 1:
    raise SystemExit("Pinned Vitre select adapter anchor changed")
generated_input.write_text(source.replace(select_before, select_after))
click_path = pathlib.Path("dev/ggoggam/vitre/core/workflow/ClickJs.kt")
click_source = upstream / "vitre-core/src/commonMain/kotlin" / click_path
click_blob = subprocess.check_output(["git", "hash-object", str(click_source)], text=True).strip()
if click_blob != "50ce117923b26a16883bd7a2428e45e148f31e3c":
    raise SystemExit("Pinned Vitre ClickJs changed; review the focus-before-click adapter")
generated_click = core / click_path
source = generated_click.read_text()
click_before = '''          el.click();
          return true;'''
click_after = focus_helper + '''
          // DOM click alone does not transfer focus/commit the previous field.
          vfocus(el,true);
          if (!el.isConnected) return 'The target was removed during focus. Take a new snapshot.';
          if (el.matches(':disabled')) return 'The target became disabled during focus. Wait for it to become enabled.';
          el.click();
          return true;'''
if source.count(click_before) != 1:
    raise SystemExit("Pinned Vitre click adapter anchor changed")
generated_click.write_text(source.replace(click_before, click_after))
wrapper_source = ROOT / "packages/mobile-app/android" if args.android else upstream
for name in ["gradlew", "gradle/wrapper/gradle-wrapper.jar", "gradle/wrapper/gradle-wrapper.properties"]:
    destination = project / name
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(wrapper_source / name, destination)
(project / "gradlew").chmod(0o755)
wrapper = project / "gradle/wrapper/gradle-wrapper.properties"
wrapper.write_text(wrapper.read_text().replace("-all.zip", "-bin.zip").replace("networkTimeout=10000", "networkTimeout=60000"))
(project / "settings.gradle.kts").write_text('''pluginManagement { repositories { mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { mavenCentral() } }
rootProject.name = "aglit-vitre-embed"
''')
common = [str(core)] + [str(upstream / module / "src/commonMain/kotlin") for module in ["vitre-agent", "vitre-mcp"]]
ios = [str(upstream / "vitre-core/src/iosMain/kotlin"), str(ROOT / "packages/mobile-app/native/vitre/src/iosMain/kotlin")]
quoted = lambda paths: ", ".join('"' + path.replace('\\', '\\\\').replace('"', '\\"') + '"' for path in paths)
(project / "build.gradle.kts").write_text('''plugins {
    kotlin("multiplatform") version "2.3.10"
    kotlin("plugin.serialization") version "2.3.10"
}
kotlin {
    iosArm64 { binaries.framework { baseName = "AglitVitre"; isStatic = true } }
    iosSimulatorArm64 { binaries.framework { baseName = "AglitVitre"; isStatic = true } }
    applyDefaultHierarchyTemplate()
    sourceSets {
        commonMain {
            kotlin.srcDirs(COMMON_DIRS)
            dependencies {
                implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
                implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
            }
        }
        iosMain { kotlin.srcDirs(IOS_DIRS) }
    }
}
'''.replace("COMMON_DIRS", quoted(common)).replace("IOS_DIRS", quoted(ios)))
(project / "gradle.properties").write_text("org.gradle.jvmargs=-Xmx1536m -Dfile.encoding=UTF-8\nkotlin.native.jvmArgs=-Xmx1536m\norg.gradle.workers.max=2\n")
if args.android:
    with (project / "gradle.properties").open("a") as properties:
        properties.write("android.useAndroidX=true\n")
    android_sources = [str(upstream / "vitre-core/src/androidMain/kotlin"), str(upstream / "vitre-core/src/jvmCommonMain/kotlin"), str(ROOT / "packages/mobile-app/native/vitre/src/androidMain/kotlin")]
    (project / "settings.gradle.kts").write_text('''pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "aglit-vitre-android"
''')
    (project / "build.gradle.kts").write_text('''plugins {
    kotlin("multiplatform") version "2.1.20"
    kotlin("plugin.serialization") version "2.1.20"
    id("com.android.library") version "8.11.0"
}
kotlin {
    androidTarget()
    sourceSets {
        commonMain {
            kotlin.srcDirs(COMMON_DIRS)
            dependencies {
                implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
                implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.8.1")
            }
        }
        androidMain {
            kotlin.srcDirs(ANDROID_DIRS)
            dependencies { implementation("androidx.webkit:webkit:1.14.0") }
        }
    }
}
android {
    namespace = "app.aglit.mobile.vitre"
    compileSdk = 36
    defaultConfig { minSdk = 24 }
}
'''.replace("COMMON_DIRS", quoted(common)).replace("ANDROID_DIRS", quoted(android_sources)))
licenses = build / "licenses"
licenses.mkdir(exist_ok=True)
shutil.copyfile(upstream / "LICENSE", licenses / "Vitre-LICENSE")
if not args.prepare_only:
    if args.android:
        subprocess.run([str(project / "gradlew"), "--no-daemon", "assembleRelease"], cwd=project, check=True)
        print(project / "build/outputs/aar/aglit-vitre-android-release.aar")
    else:
        target = "IosArm64" if args.device else "IosSimulatorArm64"
        subprocess.run([str(project / "gradlew"), "--no-daemon", "linkDebugFramework" + target], cwd=project, check=True)
        print(project / "build/bin" / ("iosArm64" if args.device else "iosSimulatorArm64") / "debugFramework/AglitVitre.framework")
