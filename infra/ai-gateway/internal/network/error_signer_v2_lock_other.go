//go:build !linux

package network

import "os"

func lockV2SigningState(string) (*os.File, error) {
	return nil, errV2Signer
}
