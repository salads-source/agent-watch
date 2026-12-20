#include "Terminal.h"
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <util.h>

// forkpty gives interactive programs a controlling terminal and their own process group.
// The child does not call Swift, Cocoa or other application code after the fork.
pid_t aw_start(const char *cwd, const char *shell, unsigned short cols, unsigned short rows, int *master) {
    struct winsize size = {.ws_col = cols, .ws_row = rows};
    const int limit = getdtablesize();
    pid_t pid = forkpty(master, NULL, NULL, &size);
    if (pid == 0) {
        for (int fd = 3; fd < limit; ++fd) close(fd);
        sigset_t mask;
        sigemptyset(&mask);
        sigprocmask(SIG_SETMASK, &mask, NULL);
        for (int i = 1; i < NSIG; i++) signal(i, SIG_DFL);
        if (chdir(cwd) == -1) {
            const char msg[] = "Cannot open the project directory.\r\n";
            write(2, msg, sizeof(msg)-1);
            _exit(126);
        }
        char *const args[] = {(char *)shell, "-l", NULL};
        execv(shell, args);
        const char msg[] = "Failed to start the login shell.\r\n";
        write(2, msg, sizeof(msg)-1);
        _exit(127);
    }
    if (pid > 0) {
        fcntl(*master, F_SETFD, FD_CLOEXEC);
        fcntl(*master, F_SETFL, O_NONBLOCK);
    }
    return pid;
}

int aw_resize(int fd, unsigned short cols, unsigned short rows) {
    struct winsize size = {.ws_col = cols, .ws_row = rows};
    return ioctl(fd, TIOCSWINSZ, &size);
}
