import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldsOf, levelOf, yearsOf, salaryOf, sponsorshipOf, clearanceOf, countryOf, workplaceOf } from '../scraper/classify.js';

test('fields from titles', () => {
  const cases = {
    'Software Engineer, Backend': ['swe'],
    'Machine Learning Engineer': ['ai'],
    'Data Engineer II': ['data'],
    'Senior Data Analyst': ['data'],
    'Site Reliability Engineer': ['infra'],
    'Engineer, Payments': ['swe'],
    'Founding Engineer': ['swe'],
    'Mechanical Engineer': [],
    'Hardware Engineer, ASIC': [],
    'Account Executive': [],
    'Technical Recruiter': [],
    'Embedded Software Engineer, Power Systems': ['swe'],
    'Research Engineer, LLM Inference': ['ai'],
    'Sales Engineer': [],
    'Registered Nurse': [],
  };
  for (const [t, want] of Object.entries(cases)) assert.deepEqual(fieldsOf(t).sort(), want.sort(), t);
  assert.ok(fieldsOf('Software Engineer, Machine Learning').includes('ai'));
});

test('levels', () => {
  assert.equal(levelOf('Software Engineering Intern, Summer 2027'), 'intern');
  assert.equal(levelOf('Software Engineer Co-op'), 'intern');
  assert.equal(levelOf('Software Engineer, New Grad 2027'), 'entry');
  assert.equal(levelOf('Software Engineer I'), 'entry');
  assert.equal(levelOf('Software Engineer In Test', 1), 'entry');
  assert.equal(levelOf('Software Engineer II'), 'mid');
  assert.equal(levelOf('Senior Software Engineer'), 'senior');
  assert.equal(levelOf('Staff Engineer'), 'senior');
  assert.equal(levelOf('Software Engineer', 5), 'mid');
  assert.equal(levelOf('Software Engineer', 8), 'senior');
  assert.equal(levelOf('Software Engineer', 0), 'entry');
  assert.equal(levelOf('Software Engineer', null, 'newgrad'), 'entry');
  assert.equal(levelOf('Internal Tools Engineer'), 'mid');
});

test('years of experience', () => {
  assert.equal(yearsOf('About us: founded 15 years ago. Requirements: 3+ years of professional software experience. 1+ years with Go'), 3);
  assert.equal(yearsOf('You have 2-4 years of experience building web apps'), 2);
  assert.equal(yearsOf('Minimum of 5 years experience in backend development'), 5);
  assert.equal(yearsOf('We have been around for 10 years.'), null);
  assert.equal(yearsOf('Must be 18 years old'), null);
  assert.equal(yearsOf('0-2 years of relevant experience'), 0);
});

test('salary', () => {
  assert.deepEqual(salaryOf('The base salary range is $120,000 - $150,000 per year.'), [120, 150]);
  assert.deepEqual(salaryOf('$135K – $200K'), [135, 200]);
  assert.deepEqual(salaryOf('Pay: $40 - $50 per hour'), [83, 104]);
  assert.equal(salaryOf('401(k) match and $5,000 learning budget'), null);
});

test('sponsorship and clearance', () => {
  assert.equal(sponsorshipOf('We are unable to sponsor visas for this role.'), 'no');
  assert.equal(sponsorshipOf('Candidates must be authorized to work in the US without sponsorship now or in the future.'), 'no');
  assert.equal(sponsorshipOf('Visa sponsorship is available for this position.'), 'yes');
  assert.equal(sponsorshipOf('Great benefits.'), null);
  assert.equal(sponsorshipOf('', 'Offers Sponsorship'), 'yes');
  assert.equal(sponsorshipOf('', 'Does Not Offer Sponsorship'), 'no');
  assert.equal(clearanceOf('Must be a U.S. citizen with an active Secret clearance.'), true);
  assert.equal(clearanceOf('This role may require compliance with export control laws.'), false);
});

test('country and workplace', () => {
  assert.equal(countryOf('San Francisco, CA'), 'us');
  assert.equal(countryOf('Toronto, ON'), 'ca');
  assert.equal(countryOf('London, UK'), 'other');
  assert.equal(countryOf('Remote (US); Toronto'), 'us');
  assert.equal(workplaceOf({ location: 'Remote - US' }), 'remote');
  assert.equal(workplaceOf({ location: 'NYC', workplace: 'Hybrid' }), 'hybrid');
  assert.equal(workplaceOf({ location: 'NYC' }), 'onsite');
});

import { skillsOf } from '../scraper/classify.js';
test('skills', () => {
  assert.deepEqual(skillsOf('We use Python, Go, and PostgreSQL on AWS; JavaScript is a plus').sort(), ['aws', 'go', 'javascript', 'postgres', 'python']);
  assert.ok(!skillsOf('JavaScript only').includes('java'));
});

test('gig and non-software titles are dropped', () => {
  for (const t of ['Earn $70 Recording Videos at Home for AI', 'Radiologist - AI Research Participants', 'Ground Loads Engineer, Air Vehicles', 'Freelance Writer - AI Training'])
    assert.deepEqual(fieldsOf(t), [], t);
  assert.deepEqual(fieldsOf('Silicon Design Engineer'), []);
  assert.equal(clearanceOf('Employee Polygraph Protection Act (EPPA) Poster'), false);
  assert.equal(clearanceOf('Requires TS/SCI with full-scope polygraph'), true);
});
