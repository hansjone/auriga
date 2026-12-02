package storage

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

// MountID returns the Linux mount identity for an already-open descriptor.
func MountID(fd int) (string, error) {
	b, err := os.ReadFile("/proc/self/fdinfo/" + strconv.Itoa(fd))
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(string(b), "\n") {
		if id, ok := strings.CutPrefix(line, "mnt_id:"); ok {
			id = strings.TrimSpace(id)
			if n, err := strconv.ParseUint(id, 10, 64); err == nil && n > 0 {
				return id, nil
			}
			break
		}
	}
	return "", fmt.Errorf("filesystem mount identity unavailable")
}
