package contracttest

import (
	"encoding/json"
	"testing"

	"github.com/hansjone/auriga/infra/gen/aiapi"
)

func TestAIChatOutputLimitOptional(t *testing.T) {
	request := aiapi.NewChatCompletionRequest("auriga", []aiapi.ChatMessage{})
	if request.HasMaxTokens() {
		t.Fatal("constructor invented an output limit")
	}
	data, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		t.Fatal(err)
	}
	if _, exists := fields["max_tokens"]; exists {
		t.Fatal("missing output limit must remain omitted on the wire")
	}
	var decoded aiapi.ChatCompletionRequest
	if err := json.Unmarshal([]byte(`{"model":"auriga","messages":[]}`), &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.HasMaxTokens() {
		t.Fatal("decoding omitted output limit invented a value")
	}
	request.SetMaxTokens(128)
	data, err = json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if value, ok := decoded.GetMaxTokensOk(); !ok || *value != 128 {
		t.Fatalf("explicit output limit did not round trip: %s", data)
	}
}
