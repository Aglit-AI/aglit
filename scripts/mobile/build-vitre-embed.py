#!/usr/bin/env python3
"""Build Vitre's in-process MCP server and iOS controller, without Android/Compose tooling."""
import argparse
import pathlib
import shutil
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
REVISION = "ab7a25ba1811cd2f7abb0cb9bf8eb317d5a71ef1"
parser = argparse.ArgumentParser()
parser.add_argument("--build-dir", type=pathlib.Path, required=True)
parser.add_argument("--device", action="store_true")
parser.add_argument("--prepare-only", action="store_true")
args = parser.parse_args()
build = args.build_dir.resolve()
if build == ROOT or ROOT in build.parents:
    parser.error("Use an owned build directory outside the source checkout")
build.mkdir(parents=True, exist_ok=True)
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
select_before = '''            "el.selectedIndex=i;" +
            "el.dispatchEvent(new Event('input',{bubbles:true}));" +
            "el.dispatchEvent(new Event('change',{bubbles:true}));" +
            "return 'ok';}"'''
select_after = '''            "if(el.focus)el.focus();" +
            "el.selectedIndex=i;" +
            "el.dispatchEvent(new Event('input',{bubbles:true}));" +
            "el.dispatchEvent(new Event('change',{bubbles:true}));" +
            "if(el.blur)el.blur();" +
            "return 'ok';}"'''
if source.count(select_before) != 1:
    raise SystemExit("Pinned Vitre select adapter anchor changed")
generated_input.write_text(source.replace(select_before, select_after))
for name in ["gradlew", "gradle/wrapper/gradle-wrapper.jar", "gradle/wrapper/gradle-wrapper.properties"]:
    destination = project / name
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(upstream / name, destination)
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
licenses = build / "licenses"
licenses.mkdir(exist_ok=True)
shutil.copyfile(upstream / "LICENSE", licenses / "Vitre-LICENSE")
if not args.prepare_only:
    target = "IosArm64" if args.device else "IosSimulatorArm64"
    subprocess.run([str(project / "gradlew"), "--no-daemon", "linkDebugFramework" + target], cwd=project, check=True)
    print(project / "build/bin" / ("iosArm64" if args.device else "iosSimulatorArm64") / "debugFramework/AglitVitre.framework")
