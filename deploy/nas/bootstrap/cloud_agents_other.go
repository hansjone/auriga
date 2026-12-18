//go:build !linux

package main

import (
	"errors"
	"io"
)

func nasCloudAgents([]string, io.Writer) error {
	return errors.New("cloud agent registration requires Linux")
}
