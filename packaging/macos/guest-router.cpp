// Private arm64 guest entry point. The upstream router still owns spawning,
// loading, unloading, its authenticated API and the child control protocol.
// Only model workers for explicitly imported files cross the VM boundary.
#include <cstdlib>
#include <cstring>
#include <unistd.h>
#include <vector>
int llama_server(int argc, char **argv);

int main(int argc, char **argv) {
    if (std::getenv("LLAMA_SERVER_ROUTER_PORT") && !std::getenv("LLAMA_SERVER_CHILD_ROLE")) {
        for (int i = 1; i+1 < argc; i++) {
            if (std::strcmp(argv[i], "--model") != 0) continue;
            char *path = realpath(argv[i+1], nullptr);
            const char mount[] = "/mnt/haccu-models/";
            bool imported = path && std::strncmp(path, mount, sizeof(mount)-1) == 0;
            std::free(path);
            if (!imported) break;
            char node[] = "/image/opt/haccu/node/bin/node";
            char worker[] = "/image/opt/haccu/src/shims/apple/worker.mjs";
            std::vector<char *> args{node, worker};
            args.insert(args.end(),argv+1,argv+argc);
            args.push_back(nullptr);
            execv(node, args.data());
            return 1;
        }
    }
    return llama_server(argc,argv);
}
