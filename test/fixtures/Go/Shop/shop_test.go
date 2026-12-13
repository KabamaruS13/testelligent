package shop

import (
	"context"
	"fmt"
	"os"
	"testing"

	"github.com/cucumber/godog"
)

type numbersKey struct{}

func InitializeScenario(sc *godog.ScenarioContext) {
	sc.Step(`^the numbers (\d+) and (\d+)$`, func(ctx context.Context, a, b int) context.Context {
		numbers := []int{a, b}
		return context.WithValue(ctx, numbersKey{}, numbers)
	})
	sc.Step(`^the sum is (\d+)$`, func(ctx context.Context, want int) error {
		got := Sum(ctx.Value(numbersKey{}).([]int)...)
		if got != want {
			return fmt.Errorf("expected %d, got %d", want, got)
		}
		return nil
	})
	sc.Step(`^the sample variable is on$`, func() error {
		value := os.Getenv("TESTELLIGENT_SAMPLE")
		if value != "on" {
			return fmt.Errorf("TESTELLIGENT_SAMPLE is %q", value)
		}
		return nil
	})
}

func TestFeatures(t *testing.T) {
	suite := godog.TestSuite{
		ScenarioInitializer: InitializeScenario,
		Options: &godog.Options{
			Format:   "pretty",
			Paths:    []string{"features"},
			TestingT: t,
		},
	}
	if suite.Run() != 0 {
		t.Fatal("non-zero status returned, failed to run feature tests")
	}
}

func TestPlain(t *testing.T) {
	if Sum(1, 2) != 3 {
		t.Fatal("Sum")
	}
}
