cmake_minimum_required(VERSION 3.22.1)
project(isosub_whisper)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(WHISPER_DIR ${CMAKE_CURRENT_SOURCE_DIR}/whisper)

set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

add_subdirectory(${WHISPER_DIR} whisper_build)

add_library(
    isosub_whisper
    SHARED
    whisper_jni.cpp
)

target_include_directories(
    isosub_whisper
    PRIVATE
    ${WHISPER_DIR}/include
    ${WHISPER_DIR}/ggml/include
)

target_compile_options(
    isosub_whisper
    PRIVATE
    -O3
    -DNDEBUG
)

target_link_libraries(
    isosub_whisper
    PRIVATE
    whisper
    android
    log
)
