//go:build !linux && !windows

package storage

import (
	"fmt"
	"os"
)

func checkInstancePurgeMounts(root string) error {
	if _, err := os.Lstat(root); os.IsNotExist(err) {
		return nil
	}
	return fmt.Errorf("cannot verify instance mount boundaries on this OS")
}
