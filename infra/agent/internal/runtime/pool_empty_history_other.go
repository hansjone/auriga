//go:build !linux

package runtime

import (
	"context"
	"fmt"
)

func verifyEmptyPoolHistory(context.Context, string, string) error {
	return fmt.Errorf("empty shared pool history verification requires Linux XFS")
}
