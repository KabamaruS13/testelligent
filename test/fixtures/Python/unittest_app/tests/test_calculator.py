import os
import unittest


class CalculatorTests(unittest.TestCase):
    def test_adds(self):
        """Adds two numbers."""
        print("adding 2 and 2")
        self.assertEqual(2 + 2, 4)

    def test_fails(self):
        self.assertEqual(2 + 2, 5)

    @unittest.skip("Not ready")
    def test_skipped(self):
        pass

    def test_sub_tests(self):
        for total in (3, 5):
            with self.subTest(total=total):
                self.assertEqual(1 + 2, total)

    def test_reads_environment(self):
        self.assertEqual(os.environ.get("TESTELLIGENT_SAMPLE"), "on")


class AsyncTests(unittest.IsolatedAsyncioTestCase):
    async def test_waits(self):
        self.assertTrue(True)
