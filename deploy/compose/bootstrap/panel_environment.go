package main

import "bytes"

// Match the whole file emitted by prepare.sh. Nothing read from compose.env
// itself may supply a project selector, a panel owner or a replacement key.
func matchesPanelComposeEnvironment(out string, keys, ops, access, env []byte) bool {
	owner, err := panelOwnerEnvironment(out)
	if err != nil || !validOpsKey(ops) {
		return false
	}
	for _, part := range [][]byte{keys, []byte("AURIGA_OPS_NOTIFICATION_KEY="), ops, {'\n'}, owner, access} {
		rest, ok := bytes.CutPrefix(env, part)
		if !ok {
			return false
		}
		env = rest
	}
	return len(env) == 0
}
