//go:build !linux

package main

import (
	"context"
	"net"
)

func dialCloud(context.Context, string) (net.Conn, error) { return nil, errCloudUnavailable }
