package calculator

import (
	"testing"

	"github.com/stretchr/testify/suite"
)

type MathSuite struct {
	suite.Suite
	base int
}

func (s *MathSuite) SetupTest() { s.base = 1 }

func (s *MathSuite) TestAddsOne() {
	s.Equal(2, Add(s.base, 1))
}

func (s *MathSuite) TestFailsInSuite() {
	s.Equal(3, Add(s.base, 1), "sums differ")
}

func (s *MathSuite) TestSubtests() {
	s.Run("small", func() { s.Equal(2, Add(1, 1)) })
	s.Run("large", func() { s.Equal(200, Add(100, 100)) })
}

func TestMathSuite(t *testing.T) {
	suite.Run(t, new(MathSuite))
}
