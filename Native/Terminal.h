#pragma once
#include <sys/types.h>
pid_t aw_start(const char *cwd, const char *shell, unsigned short cols, unsigned short rows, int *master);
int aw_resize(int fd, unsigned short cols, unsigned short rows);
