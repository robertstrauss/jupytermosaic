const { TestEnvironment } = require('jest-environment-jsdom');

module.exports = class MosaicTestEnvironment extends TestEnvironment {
  async setup() {
    await super.setup();
    this.global.structuredClone = structuredClone;
  }
};
