cmake_minimum_required(VERSION 3.15)
project(aglit_ai_sdk_cpp VERSION 0.1.1 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(cpprestsdk CONFIG QUIET)
if(NOT cpprestsdk_FOUND)
  message(WARNING "cpprestsdk not found; please install it or add find_package logic for your environment")
endif()

file(GLOB_RECURSE SDK_SOURCES
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/desktop/**/*.cpp"
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/tools/**/*.cpp"
)

add_library(aglit_ai_sdk_cpp STATIC ${SDK_SOURCES})
target_include_directories(aglit_ai_sdk_cpp PUBLIC
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/desktop"
  "${CMAKE_CURRENT_SOURCE_DIR}/generated/tools"
)
if(cpprestsdk_FOUND)
  target_link_libraries(aglit_ai_sdk_cpp PUBLIC cpprestsdk::cpprest)
endif()
