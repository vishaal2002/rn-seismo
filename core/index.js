// Analysis engine: plain ES modules with no dependencies, so the same code runs
// in Node (CLI, CI) and the browser (dashboard).
export {SESSION_FORMAT, SESSION_VERSION, SCREEN_TREE_ID, EVENT_KINDS, normalizeEvents, normalizeSession} from './schema.js';
export {DEFAULT_THRESHOLDS, resolveThresholds} from './thresholds.js';
export {analyzeSession, TOOL} from './report.js';
export {compareReports} from './compare.js';
export {reportToMarkdown, compareToMarkdown} from './markdown.js';
export {mergeSessions} from './merge.js';
export {buildVisits, visitEvents, interval, loadPhases, partition} from './visits.js';
export {percentile, median, summarize, mannWhitney} from './stats.js';
export {avoidableMs, fixId, replay, savedMs, selfTimes, triggerOf} from './cascade.js';
export {leadCall, placeLabel, placeOf} from './ledger.js';
export {fmtMs, fmtBytes, fmtPct, endpoint} from './format.js';
export {SEVERITY_RANK, CONFIDENCE_RANK} from './findings.js';
