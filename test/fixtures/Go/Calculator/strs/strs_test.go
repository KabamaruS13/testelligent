package strs_test

import (
	"strings"
	"testing"
)

func TestUpper(t *testing.T) {
	if strings.ToUpper("go") != "GO" {
		t.Fatal("ToUpper")
	}
}

func TestPanics(t *testing.T) {
	var counts map[string]int
	counts["x"] = 1
}
