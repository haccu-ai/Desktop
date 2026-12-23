cmake_minimum_required(VERSION 3.20)
project(mira_cycle_a_facts LANGUAGES CXX)

if(NOT DEFINED LLAMA_SOURCE_DIR OR NOT IS_DIRECTORY "${LLAMA_SOURCE_DIR}")
  message(FATAL_ERROR "LLAMA_SOURCE_DIR must name the governed disposable llama worktree")
endif()

set(CMAKE_CXX_STANDARD 17)
add_subdirectory("${LLAMA_SOURCE_DIR}" "${CMAKE_BINARY_DIR}/llama" EXCLUDE_FROM_ALL)
add_executable(mira-cycle-a-facts mira-cycle-a-facts.cpp)
target_link_libraries(mira-cycle-a-facts PRIVATE llama llama-common mtmd)
target_include_directories(mira-cycle-a-facts PRIVATE "${LLAMA_SOURCE_DIR}/include" "${LLAMA_SOURCE_DIR}/ggml/include")
set_target_properties(mira-cycle-a-facts PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
