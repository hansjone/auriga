module github.com/hansjone/auriga/deploy/nas/bootstrap

go 1.27.0

require (
	github.com/hansjone/auriga/deploy/bootstrap v0.0.0
	github.com/hansjone/auriga/infra/agent v0.0.0
	github.com/hansjone/auriga/infra/gen v0.0.0
	github.com/nats-io/nats.go v1.49.0
	github.com/nats-io/nkeys v0.4.15
	golang.org/x/sys v0.48.0
	google.golang.org/protobuf v1.36.11
)

require (
	github.com/klauspost/compress v1.18.7 // indirect
	github.com/nats-io/nuid v1.0.1 // indirect
	github.com/robfig/cron/v3 v3.0.1 // indirect
	github.com/santhosh-tekuri/jsonschema/v6 v6.0.3 // indirect
	go.etcd.io/bbolt v1.4.3 // indirect
	golang.org/x/crypto v0.57.0 // indirect
	golang.org/x/net v0.60.0 // indirect
	golang.org/x/text v0.42.0 // indirect
	google.golang.org/genproto/googleapis/rpc v0.0.0-20260706201446-f0a921348800 // indirect
	google.golang.org/grpc v1.84.0 // indirect
	gopkg.in/validator.v2 v2.0.1 // indirect
	gopkg.in/yaml.v3 v3.0.1 // indirect
)

replace github.com/hansjone/auriga/deploy/bootstrap => ../../bootstrap

replace github.com/hansjone/auriga/infra/gen => ../../../infra/gen

replace github.com/hansjone/auriga/infra/agent => ../../../infra/agent
