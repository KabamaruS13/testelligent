import unittest

import pytest

pytestmark = pytest.mark.slow


class CaseInPytest(unittest.TestCase):
    def test_equal(self):
        self.assertEqual(1, 1)
