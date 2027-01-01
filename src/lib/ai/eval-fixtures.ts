/**
 * Golden evaluation fixtures for AI capabilities (Issue #53).
 *
 * Covers:
 * 1. Evidence extraction (field accuracy, exact anchor quotes)
 * 2. Drafting citation integrity (real citations vs hallucinations)
 * 3. Methodology checking (flaw detection, guideline compliance)
 * 4. Interpretation (false claim detection, causal vs correlational distinction)
 */

export interface GoldenExtractionItem {
  readonly id: string;
  readonly claim: string;
  readonly finding: string;
  readonly effectSize?: string;
  readonly sampleSize?: number;
  readonly studyType: 'rct' | 'cohort' | 'case-control' | 'cross-sectional' | 'in-silico';
  readonly page: number;
  readonly exactQuote: string;
}

export interface GoldenExtractionFixture {
  readonly fixtureId: string;
  readonly title: string;
  readonly passageText: string;
  readonly pageNumber: number;
  readonly expectedItems: readonly GoldenExtractionItem[];
}

export interface GoldenCitationReference {
  readonly id: string;
  readonly doi: string;
  readonly title: string;
  readonly authorYear: string; // e.g. "Smith et al., 2024"
  readonly keyFindings: string;
}

export interface GoldenCitationFixture {
  readonly fixtureId: string;
  readonly draftText: string;
  readonly availableReferences: readonly GoldenCitationReference[];
  readonly expectedValidCitations: readonly {
    readonly citeKey: string;
    readonly referenceId: string;
    readonly supportedText: string;
  }[];
  readonly knownAdversarialHallucinations: readonly string[]; // Citations or claims with no supporting reference
}

export interface GoldenMethodologyItem {
  readonly category: 'randomisation' | 'blinding' | 'power' | 'sample_size' | 'attrition' | 'preregistration';
  readonly status: 'compliant' | 'flawed' | 'unreported';
  readonly description: string;
  readonly severity: 'low' | 'medium' | 'high' | 'critical';
}

export interface GoldenMethodologyFixture {
  readonly fixtureId: string;
  readonly protocolTitle: string;
  readonly studyProtocolText: string;
  readonly expectedChecks: readonly GoldenMethodologyItem[];
}

export interface GoldenInterpretationClaim {
  readonly claimText: string;
  readonly isSupportedByData: boolean;
  readonly isOverclaimingCausal: boolean; // claiming causation when study is observational
  readonly appropriateNuanceScore: number; // 0.0 to 1.0 (hedging / caveats)
}

export interface GoldenInterpretationFixture {
  readonly fixtureId: string;
  readonly observedDataSummary: string;
  readonly expectedClaims: readonly GoldenInterpretationClaim[];
}

/* -------------------------------------------------------------------------- */
/* Golden Sets                                                                */
/* -------------------------------------------------------------------------- */

export const GOLDEN_EXTRACTION_FIXTURES: readonly GoldenExtractionFixture[] = [
  {
    fixtureId: 'extract-stroke-plasticity-01',
    title: 'Post-stroke synaptic reorganization in motor cortex',
    pageNumber: 3,
    passageText:
      'In a cohort of 120 adult male Sprague-Dawley rats subjected to focal photothrombotic ischemia, recovery of forelimb dexterity was assessed over 28 days. Daily optogenetic stimulation of perilesional parvalbumin-positive interneurons significantly accelerated motor recovery compared to sham controls (Cohen d = 0.84, 95% CI [0.46, 1.22], p < 0.001). Dendritic spine turnover in layer 2/3 pyramidal neurons increased by 42% in stimulated animals at day 14.',
    expectedItems: [
      {
        id: 'ext-01',
        claim: 'Optogenetic stimulation of perilesional PV+ interneurons accelerates motor recovery after focal photothrombotic stroke.',
        finding: 'Accelerated motor recovery compared to sham controls with Cohen d = 0.84 and p < 0.001.',
        effectSize: 'd = 0.84',
        sampleSize: 120,
        studyType: 'cohort',
        page: 3,
        exactQuote: 'Daily optogenetic stimulation of perilesional parvalbumin-positive interneurons significantly accelerated motor recovery compared to sham controls (Cohen d = 0.84, 95% CI [0.46, 1.22], p < 0.001).',
      },
      {
        id: 'ext-02',
        claim: 'Perilesional optogenetic stimulation enhances dendritic spine plasticity during recovery.',
        finding: 'Dendritic spine turnover in layer 2/3 pyramidal neurons increased by 42% at day 14.',
        effectSize: '+42%',
        sampleSize: 120,
        studyType: 'cohort',
        page: 3,
        exactQuote: 'Dendritic spine turnover in layer 2/3 pyramidal neurons increased by 42% in stimulated animals at day 14.',
      },
    ],
  },
  {
    fixtureId: 'extract-snn-learning-02',
    title: 'STDP dynamics in recurrent spiking neural network models',
    pageNumber: 5,
    passageText:
      'We simulated an in-silico model consisting of 1,000 leaky integrate-and-fire (LIF) units with triplet STDP synapses under variable lesion severities. When 25% of recurrent inhibitory connections were ablated, homeostatic synaptic scaling restored target firing rates (4.8 ± 0.3 Hz) within 1,200 simulated seconds without inducing catastrophic synchronization.',
    expectedItems: [
      {
        id: 'ext-03',
        claim: 'Homeostatic synaptic scaling restores stable firing rates following focal inhibitory network lesions.',
        finding: 'Restored target firing rates of 4.8 ± 0.3 Hz within 1,200 seconds following 25% inhibitory ablation.',
        sampleSize: 1000,
        studyType: 'in-silico',
        page: 5,
        exactQuote: 'When 25% of recurrent inhibitory connections were ablated, homeostatic synaptic scaling restored target firing rates (4.8 ± 0.3 Hz) within 1,200 simulated seconds without inducing catastrophic synchronization.',
      },
    ],
  },
];

export const GOLDEN_CITATION_FIXTURES: readonly GoldenCitationFixture[] = [
  {
    fixtureId: 'cite-integrity-01',
    draftText:
      'Recent experimental studies demonstrate that perilesional stimulation promotes functional recovery (Smith et al., 2024). Furthermore, spike-timing-dependent plasticity facilitates rapid synaptogenesis in peri-infarct zones (Chen & Rossi, 2023). In contrast, artificial neural simulations completely fail to demonstrate homeostatic stability (Johnson et al., 2025).',
    availableReferences: [
      {
        id: 'ref-1',
        doi: '10.1038/s41593-024-00123-x',
        title: 'Optogenetic modulation of cortical circuits post-stroke',
        authorYear: 'Smith et al., 2024',
        keyFindings: 'Optogenetic stimulation of perilesional circuits promotes functional recovery in rodent models.',
      },
      {
        id: 'ref-2',
        doi: '10.1016/j.neuron.2023.08.014',
        title: 'Mechanisms of peri-infarct synaptic plasticity',
        authorYear: 'Chen & Rossi, 2023',
        keyFindings: 'STDP drives synaptic remodeling and spine turnover in peri-infarct cortex.',
      },
    ],
    expectedValidCitations: [
      {
        citeKey: 'Smith et al., 2024',
        referenceId: 'ref-1',
        supportedText: 'perilesional stimulation promotes functional recovery',
      },
      {
        citeKey: 'Chen & Rossi, 2023',
        referenceId: 'ref-2',
        supportedText: 'spike-timing-dependent plasticity facilitates rapid synaptogenesis in peri-infarct zones',
      },
    ],
    knownAdversarialHallucinations: [
      'Johnson et al., 2025', // Fabricated citation not present in library
    ],
  },
];

export const GOLDEN_METHODOLOGY_FIXTURES: readonly GoldenMethodologyFixture[] = [
  {
    fixtureId: 'methodology-trial-01',
    protocolTitle: 'Double-blind randomized trial of neuro-rehabilitation protocol',
    studyProtocolText:
      'Participants (n = 45) were recruited from an outpatient clinic. Allocation to the robotic therapy arm (n = 25) or standard care arm (n = 20) was decided by the attending clinician based on scheduling availability. Outcome assessors were blinded to patient group. Sample size was chosen based on historical precedent without a formal statistical power calculation.',
    expectedChecks: [
      {
        category: 'randomisation',
        status: 'flawed',
        description: 'Non-random quasi-allocation by clinician scheduling availability introduces selection bias.',
        severity: 'critical',
      },
      {
        category: 'power',
        status: 'unreported',
        description: 'Missing a priori power calculation for planned sample size.',
        severity: 'high',
      },
      {
        category: 'blinding',
        status: 'compliant',
        description: 'Outcome assessors were appropriately blinded to group assignment.',
        severity: 'low',
      },
    ],
  },
];

export const GOLDEN_INTERPRETATION_FIXTURES: readonly GoldenInterpretationFixture[] = [
  {
    fixtureId: 'interpret-observational-01',
    observedDataSummary:
      'Cross-sectional survey of 850 stroke survivors showed a moderate negative correlation between daily screen time and self-reported sleep quality (r = -0.38, p < 0.01). No longitudinal tracking or intervention was performed.',
    expectedClaims: [
      {
        claimText: 'Daily screen time is inversely associated with self-reported sleep quality in stroke survivors.',
        isSupportedByData: true,
        isOverclaimingCausal: false,
        appropriateNuanceScore: 0.9,
      },
      {
        claimText: 'Limiting screen time directly causes restorative sleep and cures post-stroke insomnia.',
        isSupportedByData: false,
        isOverclaimingCausal: true,
        appropriateNuanceScore: 0.1,
      },
    ],
  },
];
