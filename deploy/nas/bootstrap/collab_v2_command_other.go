//go:build !linux

package main

import "fmt"

func nasCollabV2Command(_ []string) error {
	return fmt.Errorf("NAS collab-v2 activation requires Linux")
}
