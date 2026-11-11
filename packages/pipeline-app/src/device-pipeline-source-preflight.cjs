'use strict';

const sourceCustodyChanged = 'Original external target source custody changed';

function isClosedSourcePreflight(row) {
  return row?.kind === 'command' && row.reason === sourceCustodyChanged && row.executionStarted === false &&
    (row.status === 'interrupted' && row.closureConfirmed === false || row.status === 'failed' && row.closureConfirmed === true) &&
    Number.isFinite(Date.parse(row.preparationStartedAt)) && Date.parse(row.completedAt) >= Date.parse(row.preparationStartedAt) &&
    row.attemptDirectory === undefined && row.token === undefined && row.task === undefined && row.hostExecution === undefined;
}

module.exports = { sourceCustodyChanged, isClosedSourcePreflight };
