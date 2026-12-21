//go:build !linux

package main

import (
	"errors"
	"os"
)

func lockDSHDirectory(*os.File) error { return errors.New("云端 DSH 运维仅支持 Linux amd64") }
func dshOwner(os.FileInfo, int) bool  { return false }
func readDSHKeySource(string) ([]byte, error) {
	return nil, errors.New("云端 DSH 运维仅支持 Linux amd64")
}
func readDSHCACertSource(string) ([]byte, error) {
	return nil, errors.New("云端 DSH 运维仅支持 Linux amd64")
}
func linkDSHSite(dshOptions) error { return errors.New("云端 DSH 运维仅支持 Linux amd64") }
