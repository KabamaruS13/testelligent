const base = require('@playwright/test');

exports.expect = base.expect;
exports.test = base.test.extend({
  kind: async ({}, use, info) => { await use(info.config.metadata.kind); },
});
