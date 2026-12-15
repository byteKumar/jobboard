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

test('a rank word beats a trailing "I"', () => {
  // Rocket Lab, Samsara, Braze and Axon name a senior rank with a level I.
  for (const t of ['Senior Software Engineer I', 'Sr. Software Engineer I', 'Sr Software Engineer I, Forward Deployed Engineering', 'Senior Analytics Engineer I', 'Senior Security Engineer 1, Platform', 'Sr Software Engineer I/II, Operational AI'])
    assert.equal(levelOf(t), 'senior', t);
  // New-grad phrases still win, and "Member of Technical Staff" is not a rank.
  assert.equal(levelOf('Engineer New Grad - Edge Systems Architecture'), 'entry');
  assert.equal(levelOf('Member of Technical Staff - Applied Scientist I'), 'entry');
  assert.equal(levelOf('AI Labs Rotational Fellow'), 'entry');
  assert.equal(levelOf('Site Reliability Engineer I (SRE)'), 'entry');
});

test('"campus" is a new-grad signal only as campus hiring', () => {
  assert.equal(levelOf('Solutions Engineer – State, Local, Educational (SLED) Campus Security', 5), 'mid');
  assert.notEqual(levelOf('Campus Infrastructure Project Manager'), 'entry');
  assert.equal(levelOf('Software Engineer, Campus Hire 2027'), 'entry');
  assert.equal(levelOf('Software Engineer (University/Campus Recruiting)'), 'entry');
  assert.equal(levelOf('Software Engineer - College Hire'), 'entry');
});

test('level ladders are not read as level I', () => {
  // Captivation's posting asks 14 years; the "1" in "1/2/3" must not make it entry.
  const captivation = 'Software Engineer 1/2/3 (Hybrid) - JavaScript/React/Angular/Java/Linux';
  assert.equal(yearsOf(`${captivation}. Minimum Qualifications: Bachelor's degree. 14 years of experience architecting, developing, and maintaining software solutions`), 14);
  assert.equal(levelOf(captivation, 14), 'senior');
  assert.equal(levelOf('AI Engineer I/II/III', 3), 'mid');
  assert.equal(levelOf('Application Developer Analyst Levels 1–2', 1), 'entry');
  // No years stated: the posting is open at the entry rung.
  assert.equal(levelOf('Software Engineer 1/2'), 'entry');
  assert.equal(levelOf('Web Developer 1 or 2'), 'entry');
  assert.equal(levelOf('Systems Test Engineer (I-III)'), 'entry');
  assert.equal(levelOf('Junior to Senior Fullstack Engineer multiple positions'), 'entry');
  // Not ladders.
  assert.equal(levelOf('Software Engineer I - Data Platform'), 'entry');
  assert.equal(levelOf('CFD Engineer III/IV - Weapons Performance', 5), 'senior');
  assert.equal(levelOf('Plumbing Engineer II - IV'), 'mid');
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
  assert.equal(sponsorshipOf('Please note the Company may not be able to employ candidates who have United States work authorization related to certain U.S. visa categories, or support future F-1 or H-1B sponsorship at this time.'), 'no');
  assert.equal(sponsorshipOf('', 'Offers Sponsorship'), 'yes');
  assert.equal(sponsorshipOf('', 'Does Not Offer Sponsorship'), 'no');
  assert.equal(clearanceOf('Must be a U.S. citizen with an active Secret clearance.'), true);
  assert.equal(clearanceOf('This role may require compliance with export control laws.'), false);
});

test('country and workplace', () => {
  assert.equal(countryOf('San Francisco, CA'), 'us');
  assert.equal(countryOf('Fort Worth, Texas'), 'us');
  assert.equal(countryOf('Washington D.C. (Remote)'), 'us');
  assert.equal(countryOf('Sofia, Bulgaria (Remote)'), 'other');
  assert.equal(countryOf('Kfar Saba'), 'other');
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
  for (const t of ['Sr. Electrical Engineer, Data Center Infrastructure', 'Mechanical Engineer, Data Center Infrastructure', 'Mechanical Engineer - AI Rack Scale Systems', 'Hardware Engineer, ML Infrastructure'])
    assert.deepEqual(fieldsOf(t), [], t);
  assert.ok(fieldsOf('Test Engineer, Software Infrastructure').length > 0);
  assert.ok(fieldsOf('Intermediate Test Engineer, E-commerce').length > 0);
  assert.ok(fieldsOf('Hardware Engineer, ML Compiler Software').length > 0);
  for (const t of ['Vehicle Fluids Engineer I', 'CMM Programmer (Starship)', 'Product Design Engineer (Early Career)', 'New Grad 2027 - Certification Engineer I', 'Field Applications Engineer'])
    assert.deepEqual(fieldsOf(t), [], t);
  assert.deepEqual(fieldsOf('Software Applications Engineer'), ['swe']);
  assert.deepEqual(fieldsOf('Applications Engineer, Level 3'), ['swe']);
  assert.equal(clearanceOf('Employee Polygraph Protection Act (EPPA) Poster'), false);
  assert.equal(clearanceOf('Requires TS/SCI with full-scope polygraph'), true);
});

test('US towns that share a name with foreign cities stay US', () => {
  for (const l of ['Lima, OH', 'Athens, GA', 'Valencia, CA', 'Cairo, IL', 'Peru, IN', 'Naperville, IL']) assert.equal(countryOf(l), 'us', l);
});

import { ashbySalary } from '../scraper/fetchers.js';
test('Ashby pay periods', () => {
  const pay = (interval, minValue, maxValue) => ashbySalary({ summaryComponents: [{ compensationType: 'Salary', currencyCode: 'USD', interval, minValue, maxValue }] });
  assert.deepEqual(pay('1 YEAR', 150000, 200000), [150, 200]);
  assert.deepEqual(pay('1 HOUR', 40, 50), [83, 104]);
  assert.deepEqual(pay('1 DAY', 300, 400), [78, 104]); // Coco Robotics intern, was read as $624k
  assert.deepEqual(pay('1 MONTH', 8000, 9000), [96, 108]);
  assert.deepEqual(pay('1 YEAR', 30, 35), [62, 73]); // hourly typed into a yearly field
  assert.deepEqual(pay('1 YEAR', 850000, 1100000), [850, 1100]); // real OpenAI band
});

test('export control and "not able to sponsor" (Dec 15 batch)', () => {
  assert.equal(sponsorshipOf('We are not able to sponsor visas for this role'), 'no');
  assert.equal(sponsorshipOf("We're not able to offer visa sponsorship"), 'no');
  assert.equal(sponsorshipOf('We are able to sponsor visas for this role'), 'yes');
  for (const t of [
    'ITAR REQUIREMENTS: To conform to U.S. Government export regulations, applicant must be a (i) U.S. citizen or national',
    'employment is contingent upon the candidate\'s ability to access all applicable export-controlled information without additional export licensing',
    'subject to export control restrictions by the Department of Energy under 10 CFR Part 810',
    'must be a U.S. Person as defined by ITAR',
  ]) assert.equal(clearanceOf(t), true, t);
  assert.equal(clearanceOf('This role may require compliance with export control laws.'), false);
  assert.equal(clearanceOf('We comply with all applicable export control and sanctions laws.'), false);
});
