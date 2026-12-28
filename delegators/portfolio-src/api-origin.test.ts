import assert from 'node:assert/strict';
import {getPortfolioApiBase} from './api-origin.ts';

assert.equal(getPortfolioApiBase('info.seedorf.it',true),'/api/portfolio');
assert.equal(getPortfolioApiBase('192.168.50.10',true),'/api/portfolio');
assert.equal(getPortfolioApiBase('localhost'),'/api/portfolio');
assert.equal(getPortfolioApiBase('www.thedutchstakepool.com'),'https://api.tdsp.online/api/portfolio');
