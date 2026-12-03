module.exports = app => {
    const controller = require('../controllers/stats.controller');
    const wrap = require('../utils/async-handler');
    var router = require('express').Router();
    router.get('/composition', wrap(controller.getComposition));
    router.get('/subset-vs-whole', wrap(controller.getSubsetVsWhole));
    router.get('/geo', wrap(controller.getGeo));
    router.post('/overview', wrap(controller.getOverview));
    router.get('/coverage', wrap(controller.getCoverage));
    router.get('/circuits', wrap(controller.getCircuits));
    router.get('/railroads', wrap(controller.getRailroads));
    router.get('/clergy-flows', wrap(controller.getClergyFlows));
    router.get('/path', wrap(controller.getPath));
    router.get('/diocese-check', wrap(controller.getDioceseCheck));
    router.get('/diocese-institutions', wrap(controller.getDioceseInstitutions));
    router.get('/languages', wrap(controller.getLanguages));
    // editors only: sign in with DATA_ISSUES_PASSWORD (utils/review-auth.js)
    router.get('/data-issues', require('../utils/review-auth').requireReviewer, wrap(controller.getDataIssues));
    router.get('/turnover', wrap(controller.getTurnover));
    router.get('/careers', wrap(controller.getCareers));
    router.get('/cessions', wrap(controller.getCessions));
    router.get('/southwest', wrap(controller.getSouthwest));
    router.get('/gender', wrap(controller.getGender));
    router.get('/means', wrap(controller.getMeans));
    router.get('/frontier', wrap(controller.getFrontier));
    router.get('/center-periphery', wrap(controller.getCenterPeriphery));
    router.get('/orders', wrap(controller.getOrders));
    app.use('/api/stats', router);
}
