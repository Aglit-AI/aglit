cmake_minimum_required(VERSION 3.22.1)
project(appmodules)
include(${REACT_ANDROID_DIR}/cmake-utils/ReactNative-application.cmake)

set(CODEX_TARGET_arm64-v8a aarch64-linux-android)
set(CODEX_TARGET_armeabi-v7a armv7-linux-androideabi)
set(CODEX_TARGET_x86_64 x86_64-linux-android)
set(CODEX_TARGET_x86 i686-linux-android)
set(CODEX_ARCHIVE "${AGLIT_CODEX_ROOT}/aglit-codex-embed/target/${CODEX_TARGET_${ANDROID_ABI}}/release/libaglit_mobile_codex.a")
if(NOT EXISTS "${CODEX_ARCHIVE}")
  message(FATAL_ERROR "Android Codex archive missing for ${ANDROID_ABI}; prepare native inputs first")
endif()
add_library(aglit_mobile_codex STATIC IMPORTED)
set_target_properties(aglit_mobile_codex PROPERTIES IMPORTED_LOCATION "${CODEX_ARCHIVE}")
# Keep JNI outside this directory's *.cpp glob used by React Native appmodules.
# Each library owns its own JNI_OnLoad and must not compile the other's entrypoint.
add_library(aglit_mobile_codex_jni SHARED codex/mobile-codex.cpp)
target_compile_features(aglit_mobile_codex_jni PRIVATE cxx_std_17)
# The C++17 codecvt conversion handles JNI UTF-16 without modified-UTF8 loss.
# libc++ marks it deprecated, but it remains supported in this pinned standard.
target_compile_options(aglit_mobile_codex_jni PRIVATE "-Wno-error=deprecated-declarations")
# Keep static engine internals private so unused sections can be discarded.
# JNI entry points are defined by this shared target and remain exported.
target_link_options(aglit_mobile_codex_jni PRIVATE
    "-Wl,-z,max-page-size=16384"
    "-Wl,--exclude-libs,ALL"
    "-Wl,--gc-sections")
target_link_libraries(aglit_mobile_codex_jni aglit_mobile_codex android log dl z m)
set(PROXY_ARCHIVE "${AGLIT_CODEX_ROOT}/proxy/${ANDROID_ABI}/libaglit_mobile_proxy.so")
if(NOT EXISTS "${PROXY_ARCHIVE}")
  message(FATAL_ERROR "Android OAuth proxy library missing for ${ANDROID_ABI}; prepare native inputs first")
endif()
add_library(aglit_mobile_proxy SHARED IMPORTED)
set_target_properties(aglit_mobile_proxy PROPERTIES IMPORTED_LOCATION "${PROXY_ARCHIVE}" IMPORTED_NO_SONAME TRUE)
target_compile_definitions(aglit_mobile_codex_jni PRIVATE AGLIT_PROXY_EMBEDDED=1)
target_link_libraries(aglit_mobile_codex_jni aglit_mobile_proxy)

# Packaged native executables run from Android's extracted read-only APK directory.
add_executable(aglit_computer_launcher native-computer/launcher.c)
set_target_properties(aglit_computer_launcher PROPERTIES OUTPUT_NAME "libaglit_computer_launcher" SUFFIX ".so")
target_link_options(aglit_computer_launcher PRIVATE "-Wl,-z,max-page-size=16384")
add_library(aglit_computer_ports SHARED native-computer/ports.c)
target_link_options(aglit_computer_ports PRIVATE "-Wl,-z,max-page-size=16384")
target_link_libraries(aglit_computer_ports dl)
