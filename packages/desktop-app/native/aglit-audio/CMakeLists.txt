cmake_minimum_required(VERSION 3.20)
project(AglitAudio VERSION 1.0.0 LANGUAGES CXX)
if(NOT APPLE)
  message(FATAL_ERROR "AglitAudio is a macOS AudioServerPlugIn")
endif()
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
include(FetchContent)
FetchContent_Declare(libaspl
  URL https://codeload.github.com/gavv/libASPL/tar.gz/633e0f70203edd87d320fc5a3cae901e1363aac5
  URL_HASH SHA256=8583fb549419eab14b5c636ee4eb1f0b1df74c534eaf2f990d8bb0fb5de6e01b
  DOWNLOAD_EXTRACT_TIMESTAMP FALSE
  SOURCE_SUBDIR aglit-unused-upstream-build)
FetchContent_MakeAvailable(libaspl)
# Upstream's checked-in generated sources are pinned in the archive. Do not
# invoke its generators, examples, installer, or optional dependency downloads.
file(GLOB ASPL_SOURCES CONFIGURE_DEPENDS "${libaspl_SOURCE_DIR}/src/*.cpp")
add_library(aglit_aspl STATIC ${ASPL_SOURCES})
target_include_directories(aglit_aspl PUBLIC "${libaspl_SOURCE_DIR}/include")
target_compile_options(aglit_aspl PRIVATE -Wno-unused-parameter)
find_library(CORE_FOUNDATION CoreFoundation REQUIRED)
target_link_libraries(aglit_aspl PUBLIC ${CORE_FOUNDATION})
add_library(AglitAudio MODULE Driver.cpp)
target_link_libraries(AglitAudio PRIVATE aglit_aspl)
set_target_properties(AglitAudio PROPERTIES
  BUNDLE TRUE BUNDLE_EXTENSION driver PREFIX "" SUFFIX ""
  MACOSX_BUNDLE_INFO_PLIST "${CMAKE_CURRENT_SOURCE_DIR}/Info.plist.in")
add_custom_command(TARGET AglitAudio POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E make_directory "$<TARGET_BUNDLE_DIR:AglitAudio>/Contents/Resources"
  COMMAND ${CMAKE_COMMAND} -E copy "${libaspl_SOURCE_DIR}/LICENSE" "$<TARGET_BUNDLE_DIR:AglitAudio>/Contents/Resources/LICENSE.libASPL"
  COMMAND ${CMAKE_COMMAND} -E copy "${libaspl_SOURCE_DIR}/LICENSE.apple2012" "$<TARGET_BUNDLE_DIR:AglitAudio>/Contents/Resources/LICENSE.apple2012"
  COMMAND ${CMAKE_COMMAND} -E copy "${libaspl_SOURCE_DIR}/LICENSE.apple2020" "$<TARGET_BUNDLE_DIR:AglitAudio>/Contents/Resources/LICENSE.apple2020")
# Release signing belongs to the existing native producer. This target never
# installs a driver, changes audio defaults, or restarts the audio server.
install(DIRECTORY "$<TARGET_BUNDLE_DIR:AglitAudio>" DESTINATION audio)

option(AGLIT_AUDIO_BUILD_CHECKS "Build focused native audio checks" OFF)
if(AGLIT_AUDIO_BUILD_CHECKS)
  enable_testing()
  add_executable(aglit-audio-pcm-check LoopbackBuffer.test.cpp)
  add_executable(aglit-audio-plugin-check Driver.test.cpp)
  target_link_libraries(aglit-audio-plugin-check PRIVATE ${CORE_FOUNDATION})
  target_compile_options(aglit-audio-pcm-check PRIVATE -UNDEBUG)
  target_compile_options(aglit-audio-plugin-check PRIVATE -UNDEBUG)
  add_test(NAME microphone-pcm COMMAND aglit-audio-pcm-check)
  add_test(NAME microphone-plugin COMMAND aglit-audio-plugin-check $<TARGET_FILE:AglitAudio>)
endif()
