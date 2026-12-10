const assert = require('node:assert');
const { Given, Then, When } = require('@cucumber/cucumber');

Given('a new calculator', function () { this.first = this.second = this.result = 0; });
Given('the first number is {int}', function (n) { this.first = n; });
Given('the second number is {int}', function (n) { this.second = n; });
When('the two numbers are added', function () {
  this.result = this.first + this.second;
  console.log(`added ${this.first} and ${this.second}`);
});
Then('the result should be {int}', function (n) { assert.strictEqual(this.result, n); });
Then('the variable {word} is {string}', function (name, value) { assert.strictEqual(process.env[name], value); });
