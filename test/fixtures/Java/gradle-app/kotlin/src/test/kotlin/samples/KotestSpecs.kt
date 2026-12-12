package samples

import io.kotest.core.spec.style.BehaviorSpec
import io.kotest.core.spec.style.DescribeSpec
import io.kotest.core.spec.style.FreeSpec
import io.kotest.core.spec.style.FunSpec
import io.kotest.core.spec.style.ShouldSpec
import io.kotest.core.spec.style.StringSpec
import io.kotest.core.spec.style.WordSpec
import io.kotest.matchers.shouldBe

class FunSpecTest : FunSpec({
    test("adds") {
        println("adding 2 and 2")
        2 + 2 shouldBe 4
    }
    test("fails") { 2 + 2 shouldBe 5 }
    xtest("skipped") { }
    context("inside a context") {
        test("works") { true shouldBe true }
        for (n in 1..2) test("loop $n") { n shouldBe n }
    }
})

class StringSpecTest : StringSpec({
    "length should return size of string" { "hello".length shouldBe 5 }
    "off".config(enabled = false) { }
})

class DescribeSpecTest : DescribeSpec({
    describe("a shop") {
        it("sells") { 1 shouldBe 1 }
        describe("when closed") { it("does not sell") { 1 shouldBe 2 } }
    }
})

class ShouldSpecTest : ShouldSpec({
    should("be short") { 1 shouldBe 1 }
    context("nested") { should("be shorter") { 1 shouldBe 1 } }
})

class BehaviorSpecTest : BehaviorSpec({
    given("a calculator") {
        `when`("two numbers are added") {
            then("the sum comes out") { 1 + 1 shouldBe 2 }
        }
    }
})

class FreeSpecTest : FreeSpec({
    "outer" - {
        "inner" { 1 shouldBe 1 }
    }
})

class WordSpecTest : WordSpec({
    "a word" should {
        "have letters" { 1 shouldBe 1 }
    }
})
