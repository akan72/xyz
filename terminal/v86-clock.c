// The restored kernel still has build time. Read the emulated RTC directly
// so syncing it doesn't fault in date and its libraries over 9p on every boot.
#include <fcntl.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>

int main(void) {
    for (;; sleep(1)) {
        int fd = open("/sys/class/rtc/rtc0/since_epoch", O_RDONLY);
        if (fd < 0) continue;
        char text[32];
        ssize_t n = read(fd, text, sizeof text - 1);
        close(fd);
        if (n <= 0) continue;
        text[n] = 0;
        char *end;
        time_t rtc = strtoll(text, &end, 10);
        if (end == text || *end != '\n' || rtc <= 0) continue;
        time_t now = time(NULL);
        if (rtc > now + 2 || rtc < now - 2) {
            struct timespec ts = { .tv_sec = rtc };
            clock_settime(CLOCK_REALTIME, &ts);
        }
    }
}
