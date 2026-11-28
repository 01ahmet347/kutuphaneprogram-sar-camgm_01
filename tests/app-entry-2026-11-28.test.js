import test from 'node:test';
import assert from 'node:assert/strict';
import {checkAppEntry} from '../scripts/check-app-entry.js';
test('active entry, version and admin navigation are wired',()=>assert.equal(checkAppEntry(),true));
