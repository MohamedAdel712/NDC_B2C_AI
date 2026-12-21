// Automation lifecycle tools — public API barrel (package export `./lifecycle`).
//
// Clean Start: automation code lives only in the configured Automation Root, so the surviving API is
// root resolution, the add-only write gate, and the cleanup/retirement safety guards. The baseline,
// merge, promotion, ownership and git/hash helper modules were removed with the baseline model.

module.exports = {
  ...require('./automationRoot'),
  ...require('./automationWrite'),
  ...require('./placement'),
  ...require('./cleanup'),
};
