// Package collectors holds the collectors compiled into the agent. Modules can't add code:
// they can only ask the core to turn these on (ARCHITECTURE §8.3).
package collectors

import (
	"context"
	"encoding/json"
	"errors"
)

// Collector produces readings on an interval.
type Collector interface {
	Name() string
	Version() int
	Collect(ctx context.Context) (any, error)
}

// Actor is a collector that can also run actions (for example docker start/stop in Phase 6).
type Actor interface {
	Actions() []string
	Act(ctx context.Context, action string, params json.RawMessage) (any, error)
}

// ErrUnknownAction is returned for an action the collector doesn't have.
var ErrUnknownAction = errors.New("unknown action")
