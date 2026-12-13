package calculator

import (
	"fmt"
	"os"
	"testing"
)

func TestAdds(t *testing.T) {
	if Add(1, 2) != 3 {
		t.Fatal("1 + 2 should be 3")
	}
}

func TestFails(t *testing.T) {
	fmt.Println("printed by TestFails")
	t.Errorf("got %d, want %d", Add(1, 1), 3)
}

func TestSkipped(t *testing.T) {
	t.Skip("Not ready")
}

func TestAddsMany(t *testing.T) {
	cases := []struct {
		name    string
		a, b, s int
	}{
		{"one and two", 1, 2, 3},
		{"two and two", 2, 2, 5},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := Add(c.a, c.b); got != c.s {
				t.Errorf("Add(%d, %d) = %d, want %d", c.a, c.b, got, c.s)
			}
		})
	}
}

func TestReadsEnvironment(t *testing.T) {
	value := os.Getenv("TESTELLIGENT_SAMPLE")
	if value != "on" {
		t.Fatalf("TESTELLIGENT_SAMPLE is %q", value)
	}
}

func ExampleAdd() {
	fmt.Println(Add(2, 2))
	// Output: 4
}

func FuzzAdd(f *testing.F) {
	f.Add(1, 2)
	f.Fuzz(func(t *testing.T, a, b int) {
		if Add(a, b) != Add(b, a) {
			t.Fatal("not commutative")
		}
	})
}
