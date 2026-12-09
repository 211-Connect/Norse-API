/**
 * Tier 2 needs that often come with another Tier 2 need in a different area
 * (the second broaden question, `related:<code>`). Directed: a row lists the
 * needs offered after its source need. Reasoned from the need tree, not counted;
 * replace rows with counted pairs when a query log is read. The engine does
 * not change.
 */
export const RELATED_NEEDS: Record<
  string,
  readonly { code: string; reason: string }[]
> = {
  'N-HOU-01': [
    {
      code: 'N-SAF-01',
      reason:
        'family violence is a common cause of sudden loss of shelter; DV shelters',
    },
    {
      code: 'N-FOD-04',
      reason: 'people without shelter rely on meal programs',
    },
    {
      code: 'N-HLT-01',
      reason: 'living outside leaves health problems untreated',
    },
  ],
  'N-HOU-02': [
    { code: 'N-MON-01', reason: 'a rent gap is a money gap' },
    { code: 'N-LEG-02', reason: 'an eviction notice needs legal help' },
    { code: 'N-FOD-01', reason: 'rent takes the food budget' },
  ],
  'N-HOU-03': [
    { code: 'N-LEG-02', reason: 'tenant rights force repairs' },
    { code: 'N-HLT-01', reason: 'mold, lead and pests harm health' },
  ],
  'N-HOU-04': [
    { code: 'N-MON-03', reason: 'vouchers and benefits pay rent' },
    { code: 'N-WRK-01', reason: 'stable income keeps a lease' },
    { code: 'N-TRN-04', reason: 'getting into a new place needs a move' },
  ],
  'N-HOU-05': [
    { code: 'N-MON-01', reason: 'a shut-off follows unpaid bills' },
    { code: 'N-FOD-01', reason: 'heat-or-eat trade-off' },
  ],
  'N-FOD-01': [
    { code: 'N-MON-03', reason: 'SNAP and cash benefits add to food money' },
    { code: 'N-HOU-05', reason: 'heat-or-eat trade-off' },
    {
      code: 'N-ESS-03',
      reason: 'pantries and hygiene banks serve the same budget gap',
    },
  ],
  'N-FOD-02': [
    { code: 'N-MON-03', reason: 'one benefits office, one application' },
    {
      code: 'N-HLT-02',
      reason: 'Medicaid is often applied for with SNAP and WIC',
    },
  ],
  'N-FOD-03': [
    { code: 'N-HLT-01', reason: 'special diets follow a medical condition' },
    {
      code: 'N-REL-02',
      reason: 'baby formula needs go with parenting support',
    },
  ],
  'N-FOD-04': [
    {
      code: 'N-DLC-01',
      reason: 'meal delivery serves people who need help at home',
    },
    { code: 'N-REL-03', reason: 'group meals also answer isolation' },
    { code: 'N-TRN-01', reason: 'no ride to the meal site' },
  ],
  'N-FOD-05': [
    { code: 'N-HOU-05', reason: 'a water shut-off is a utility problem' },
    { code: 'N-DIS-01', reason: 'unsafe water follows a disaster' },
  ],
  'N-FOD-06': [],
  'N-MON-01': [
    { code: 'N-FOD-01', reason: 'short on money means short on food' },
    { code: 'N-HOU-02', reason: 'rent is the largest bill' },
    { code: 'N-HOU-05', reason: 'utility bills fall behind' },
  ],
  'N-MON-02': [
    { code: 'N-WRK-01', reason: 'lost income is often a lost job' },
    { code: 'N-FOD-01', reason: 'less income, less food' },
    { code: 'N-HOU-02', reason: 'less income, rent at risk' },
  ],
  'N-MON-03': [
    { code: 'N-FOD-02', reason: 'SNAP and WIC are benefits too' },
    { code: 'N-HLT-02', reason: 'Medicaid is a benefit too' },
    { code: 'N-ACC-02', reason: 'help to fill out applications' },
  ],
  'N-MON-04': [
    { code: 'N-LEG-01', reason: 'collections become court cases' },
    { code: 'N-SAF-06', reason: 'scams create debt' },
  ],
  'N-MON-05': [{ code: 'N-LEG-01', reason: 'tax disputes need legal help' }],
  'N-ESS-01': [
    {
      code: 'N-FOD-01',
      reason: 'clothing and food banks serve the same households',
    },
  ],
  'N-ESS-02': [
    { code: 'N-HOU-04', reason: 'a new home needs furniture' },
    { code: 'N-TRN-04', reason: 'furniture comes with a move' },
  ],
  'N-ESS-03': [
    {
      code: 'N-FOD-01',
      reason: 'pantries stock hygiene items; same budget gap',
    },
    { code: 'N-HOU-01', reason: 'people without shelter lack hygiene access' },
  ],
  'N-ESS-04': [
    { code: 'N-LRN-01', reason: 'school supplies go with school needs' },
    { code: 'N-REL-02', reason: 'holiday and school help reach parents' },
  ],
  'N-COM-01': [
    { code: 'N-MON-03', reason: 'Lifeline phones come through benefits' },
    { code: 'N-WRK-01', reason: 'a job search needs a phone' },
  ],
  'N-COM-02': [
    { code: 'N-LRN-05', reason: 'internet without skills does not help' },
    { code: 'N-LRN-01', reason: 'school work at home needs internet' },
  ],
  'N-COM-03': [
    { code: 'N-LRN-05', reason: 'a computer needs the skills to use it' },
    { code: 'N-WRK-01', reason: 'job applications are online' },
  ],
  'N-HLT-01': [
    { code: 'N-TRN-01', reason: 'no ride to the appointment' },
    {
      code: 'N-DLC-01',
      reason: 'care at home goes with medical care (gold set: 4)',
    },
    { code: 'N-ACC-01', reason: 'an interpreter for the visit' },
  ],
  'N-HLT-02': [
    { code: 'N-MON-03', reason: 'coverage is a public benefit' },
    { code: 'N-ACC-02', reason: 'help to enroll' },
  ],
  'N-HLT-03': [
    { code: 'N-MON-01', reason: 'the cost of medicine' },
    { code: 'N-DLC-04', reason: 'supplies and equipment come together' },
  ],
  'N-HLT-04': [
    { code: 'N-MON-04', reason: 'medical bills become debt' },
    { code: 'N-MON-01', reason: 'bills strain the budget' },
    { code: 'N-LEG-01', reason: 'billing disputes need legal help' },
  ],
  'N-HLT-05': [{ code: 'N-TRN-01', reason: 'no ride to the appointment' }],
  'N-HLT-06': [
    { code: 'N-REL-02', reason: 'pregnancy leads to parenting support' },
    { code: 'N-FOD-02', reason: 'WIC during pregnancy' },
  ],
  'N-HLT-07': [],
  'N-HLT-08': [
    { code: 'N-MHS-02', reason: 'grief follows end of life' },
    { code: 'N-DLC-05', reason: 'family caregivers need support' },
    { code: 'N-LEG-07', reason: 'estate and advance directives' },
  ],
  'N-HLT-09': [
    { code: 'N-ACC-01', reason: "health information in the person's language" },
    { code: 'N-ACC-02', reason: 'help to find the right service' },
  ],
  'N-DLC-01': [
    {
      code: 'N-HLT-01',
      reason: 'care at home goes with medical care (gold set: 4)',
    },
    { code: 'N-FOD-04', reason: 'meal delivery' },
    { code: 'N-TRN-01', reason: 'rides for people who need daily help' },
  ],
  'N-DLC-02': [
    { code: 'N-WRK-01', reason: 'child care lets a parent work' },
    { code: 'N-REL-02', reason: 'child care goes with parenting support' },
  ],
  'N-DLC-03': [
    { code: 'N-HOU-04', reason: 'supportive living is a housing need' },
    { code: 'N-HLT-01', reason: 'medical care in supportive living' },
  ],
  'N-DLC-04': [
    {
      code: 'N-HLT-03',
      reason: 'equipment and medical supplies come together',
    },
    { code: 'N-HLT-02', reason: 'coverage pays for equipment' },
  ],
  'N-DLC-05': [
    { code: 'N-REL-03', reason: 'caregivers become isolated' },
    { code: 'N-LEG-07', reason: 'guardianship for the person cared for' },
  ],
  'N-DLC-06': [],
  'N-MHS-01': [
    { code: 'N-REL-03', reason: 'isolation and mental health go together' },
    { code: 'N-HLT-03', reason: 'medication' },
  ],
  'N-MHS-02': [
    { code: 'N-REL-03', reason: 'loss leads to isolation' },
    { code: 'N-HLT-08', reason: 'end of life care' },
    { code: 'N-LEG-07', reason: 'estate matters after a death' },
  ],
  'N-MHS-03': [
    { code: 'N-DLC-03', reason: 'recovery housing' },
    { code: 'N-LEG-05', reason: 'substance use and justice involvement' },
    { code: 'N-HLT-01', reason: 'medical care in recovery' },
  ],
  'N-SAF-01': [
    { code: 'N-HOU-01', reason: 'DV shelter' },
    { code: 'N-LEG-01', reason: 'protection orders' },
  ],
  'N-SAF-02': [
    { code: 'N-REL-02', reason: 'parenting support' },
    { code: 'N-LEG-01', reason: 'custody and protection orders' },
  ],
  'N-SAF-03': [
    { code: 'N-DLC-05', reason: 'caregiver support' },
    { code: 'N-LEG-07', reason: 'guardianship' },
    { code: 'N-DLC-01', reason: 'safe help at home' },
  ],
  'N-SAF-04': [
    { code: 'N-HLT-06', reason: 'exam and care after an assault' },
    { code: 'N-LEG-04', reason: 'visas for trafficking victims' },
    { code: 'N-HOU-01', reason: 'safe shelter' },
  ],
  'N-SAF-05': [
    { code: 'N-LEG-01', reason: 'victim legal help' },
    { code: 'N-MON-01', reason: 'victim compensation' },
  ],
  'N-SAF-06': [
    { code: 'N-MON-04', reason: 'scams create debt' },
    { code: 'N-LEG-06', reason: 'identity theft needs new documents' },
  ],
  'N-REL-01': [
    { code: 'N-LEG-01', reason: 'custody and divorce' },
    { code: 'N-HOU-02', reason: 'a separation puts housing at risk' },
  ],
  'N-REL-02': [
    { code: 'N-DLC-02', reason: 'child care' },
    { code: 'N-FOD-02', reason: 'WIC' },
    { code: 'N-LRN-01', reason: 'school needs' },
  ],
  'N-REL-03': [
    { code: 'N-FOD-04', reason: 'group meals' },
    { code: 'N-TRN-01', reason: 'no ride to see people' },
  ],
  'N-REL-04': [],
  'N-WRK-01': [
    { code: 'N-MON-02', reason: 'lost job, lost income' },
    { code: 'N-LRN-04', reason: 'training for a new job (gold set: 2)' },
    { code: 'N-TRN-01', reason: 'a ride to work' },
  ],
  'N-WRK-02': [
    { code: 'N-LEG-03', reason: 'workplace discrimination' },
    { code: 'N-LEG-01', reason: 'wage and job disputes' },
  ],
  'N-WRK-03': [{ code: 'N-LRN-04', reason: 'business training' }],
  'N-LRN-01': [
    { code: 'N-DLC-02', reason: 'after-school care' },
    { code: 'N-ESS-04', reason: 'school supplies' },
    { code: 'N-COM-02', reason: 'internet for school work' },
  ],
  'N-LRN-02': [{ code: 'N-WRK-01', reason: 'reading skills for a job' }],
  'N-LRN-03': [
    { code: 'N-ACC-01', reason: 'language help now' },
    { code: 'N-LEG-04', reason: 'immigration status' },
    { code: 'N-WRK-01', reason: 'a job after English classes' },
  ],
  'N-LRN-04': [
    { code: 'N-WRK-01', reason: 'school to job (gold set: 2)' },
    { code: 'N-DLC-02', reason: 'child care while in school' },
  ],
  'N-LRN-05': [
    { code: 'N-COM-03', reason: 'a computer to practice on' },
    { code: 'N-COM-02', reason: 'internet to practice on' },
  ],
  'N-TRN-01': [
    { code: 'N-HLT-01', reason: 'medical rides' },
    { code: 'N-WRK-01', reason: 'rides to work' },
  ],
  'N-TRN-02': [
    { code: 'N-MON-01', reason: 'the cost of repairs' },
    { code: 'N-WRK-01', reason: 'a car to keep a job' },
  ],
  'N-TRN-03': [],
  'N-TRN-04': [
    { code: 'N-HOU-04', reason: 'the new home' },
    { code: 'N-ESS-02', reason: 'furniture for the new home' },
  ],
  'N-LEG-01': [{ code: 'N-MON-04', reason: 'debt cases are civil cases' }],
  'N-LEG-02': [
    { code: 'N-HOU-02', reason: 'eviction and rent help' },
    { code: 'N-MON-01', reason: 'money to settle the debt' },
  ],
  'N-LEG-03': [{ code: 'N-WRK-02', reason: 'workplace problems' }],
  'N-LEG-04': [
    { code: 'N-ACC-01', reason: 'language help' },
    { code: 'N-LRN-03', reason: 'English classes' },
  ],
  'N-LEG-05': [
    { code: 'N-WRK-01', reason: 'reentry jobs' },
    { code: 'N-HOU-04', reason: 'reentry housing' },
    { code: 'N-MHS-03', reason: 'substance use treatment' },
  ],
  'N-LEG-06': [
    { code: 'N-MON-03', reason: 'benefits need an ID' },
    { code: 'N-WRK-01', reason: 'a job needs an ID' },
  ],
  'N-LEG-07': [
    { code: 'N-DLC-05', reason: 'caregiver support' },
    { code: 'N-HLT-08', reason: 'end of life planning' },
  ],
  'N-LEG-08': [],
  'N-ACC-01': [
    { code: 'N-LRN-03', reason: 'English classes' },
    { code: 'N-LEG-04', reason: 'immigration help' },
  ],
  'N-ACC-02': [
    { code: 'N-MON-03', reason: 'benefits' },
    { code: 'N-HLT-02', reason: 'health coverage' },
  ],
  'N-DIS-01': [
    { code: 'N-HOU-01', reason: 'shelter after a disaster' },
    { code: 'N-FOD-04', reason: 'meals after a disaster' },
    { code: 'N-MON-02', reason: 'lost income after a disaster' },
  ],
};

export const relatedNeeds = (code: string): readonly string[] =>
  (RELATED_NEEDS[code] ?? []).map((r) => r.code);

/**
 * Lucas 2026-12-09 (T4 rule, 18:43 answer): broaden options start with Mental
 * Health, then Safety, then Substance Use, in that order. He named the three
 * areas, so no data rule picks them. A group is a code prefix.
 */
const CRISIS_FIRST: readonly string[] = [
  'N-MHS-01',
  'N-MHS-02',
  'N-SAF-',
  'N-MHS-03',
];

export const crisisRank = (code: string): number => {
  const i = CRISIS_FIRST.findIndex((p) => code.startsWith(p));
  return i === -1 ? CRISIS_FIRST.length : i;
};

/**
 * Needs that also set the urgency of the search when picked ("A Place to Sleep
 * Tonight" means help today: U-1, Lucas 2026-12-07).
 */
export const NEED_URGENCY: Readonly<Record<string, 'U-1'>> = {
  'N-HOU-01': 'U-1',
};
