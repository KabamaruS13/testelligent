import os

import pytest


def test_adds():
    print("adding 2 and 2")
    assert 2 + 2 == 4


@pytest.mark.slow
def test_fails():
    assert 2 + 2 == 5


@pytest.mark.skip(reason="Not ready")
def test_skipped():
    pass


@pytest.mark.parametrize("a,b,total", [(1, 2, 3), (2, 2, 5)])
def test_adds_many(a, b, total):
    assert a + b == total


def test_reads_environment():
    # Read first: pytest prints every value in a failing assert, which would be the whole environment.
    value = os.environ.get("TESTELLIGENT_SAMPLE")
    assert value == "on"


async def helper():
    """def test_in_docstring(): pass"""


class TestBox:
    def test_opens(self):
        assert True

    class TestLid:
        def test_lifts(self):
            assert True


@pytest.fixture
def broken():
    raise RuntimeError("fixture broke")


def test_setup_error(broken):
    pass
