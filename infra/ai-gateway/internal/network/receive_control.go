package network

import "encoding/json"

func receiveOperation(op string) bool {
	return op == "receive_set" || op == "contact_assign" || op == "contact_route" ||
		op == "attempt_begin" || op == "execution_admit"
}

func decodeReceiveRequest(raw []byte, op string) (map[string]json.RawMessage, *AppError) {
	fields := "app_version type request_id boot_id "
	switch op {
	case "receive_set", "contact_assign", "contact_route":
		fields += "epoch"
	case "attempt_begin":
		fields += "epoch attempt_id delivery_id recipient_id purpose"
	case "execution_admit":
		fields += "connection_epoch recipient_id target host_request_id attempt_id"
	default:
		return nil, protocolError("", "receive operation")
	}
	m, ok := sourceObject(raw, fields)
	valid := ok && registrationVersion.MatchString(registrationString(m["app_version"])) && registrationString(m["type"]) == op && sourceIDs(m, "request_id boot_id")
	epoch := "epoch"
	if op == "execution_admit" {
		epoch = "connection_epoch"
	}
	valid = valid && registrationNumber(m[epoch], true)
	switch op {
	case "contact_assign":
		valid = valid && sourceIDs(m, "contact_id registration_id creation_attempt_id") &&
			registrationNumber(m["decision_version"], true) && m["assigned_address"] != nil
	case "contact_route":
		valid = valid && sourceIDs(m, "source_binding")
		if m["contact_id"] != nil {
			valid = valid && sourceIDs(m, "contact_id") && m["producer_epoch"] == nil &&
				m["producer_key"] == nil && m["response_deadline"] == nil
		} else {
			valid = valid && registrationNumber(m["producer_epoch"], true) &&
				sourceIDs(m, "producer_key") && sourceTimes(m, "response_deadline")
		}
	case "receive_set":
		switch {
		case string(m["scope"]) == `"node"`:
			valid = valid && m["registration"] == nil
			if m["enabled"] != nil || m["expected_version"] != nil {
				valid = valid && validReceiveUpdate(m)
			}
			if m["preference_revision"] != nil {
				valid = valid && validReceiveUpdate(m) && sourceIDs(m, "preference_revision")
			}
		case m["scope"] == nil:
			valid = valid && m["preference_revision"] == nil &&
				sourceRegistration(m["registration"]) && validReceiveUpdate(m)
		default:
			valid = false
		}
	case "attempt_begin":
		valid = valid && sourceIDs(m, "attempt_id delivery_id recipient_id") && registrationString(m["purpose"]) == "process"
	case "execution_admit":
		valid = valid && sourceIDs(m, "recipient_id host_request_id attempt_id") && registrationString(m["host_request_id"]) == registrationString(m["recipient_id"])
	}
	if !valid {
		return nil, protocolError(registrationString(m["request_id"]), "receive control")
	}
	return m, nil
}

func validReceiveUpdate(m map[string]json.RawMessage) bool {
	return registrationNumber(m["expected_version"], true) &&
		(string(m["enabled"]) == "true" || string(m["enabled"]) == "false")
}
