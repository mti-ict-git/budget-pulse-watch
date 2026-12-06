// Status groups used by the dashboard pipeline and the PRF Monitoring filter. Values are the
// statuses found in production on 2026-11-27.
const test = require('node:test');
const assert = require('node:assert/strict');
const { statusGroupOf, statusGroupSql, isStatusGroup } = require('../dist/utils/prfStatusGroups');

test('Pronto statuses map to the pipeline groups', () => {
  const cases = {
    'Req. Approval Reqd': 'waiting_approval',
    'PO Approval required': 'waiting_approval',
    'Req. Approved': 'approved',
    'On order': 'on_order',
    'In transit': 'on_order',
    Intansit: 'on_order',
    Completed: 'completed',
    Cancelled: 'cancelled',
    Rejected: 'cancelled',
    'Updated:26552': 'completed', // Pronto code 70: received in full, invoice not recorded yet
    'Updated:DOMTU010017': 'completed',
    'Updated': 'unknown',
    '': 'unknown',
  };
  for (const [status, group] of Object.entries(cases)) {
    assert.equal(statusGroupOf(status), group, status);
  }
  assert.equal(statusGroupOf(null), 'unknown');
  assert.equal(statusGroupOf('  completed  '), 'completed');
});

test('the SQL rules list every group and check cancel before complete and approval', () => {
  const sql = statusGroupSql('p.Status');
  for (const g of ['waiting_approval', 'approved', 'on_order', 'completed', 'cancelled', 'unknown']) {
    assert.ok(sql.includes(`'${g}'`), g);
  }
  assert.ok(sql.indexOf("'cancelled'") < sql.indexOf("'completed'"));
  assert.ok(sql.indexOf("'waiting_approval'") < sql.indexOf("'approved'"));
  assert.equal(isStatusGroup('on_order'), true);
  assert.equal(isStatusGroup("on_order'; --"), false);
});
