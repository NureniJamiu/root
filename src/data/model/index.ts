/**
 * The M0 typed-graph contract: node types, relations, provenance, stages and
 * the rule-engine types. See `README.md` in this folder.
 */
export {
  NODE_FAMILIES,
  NODE_TYPE_IDS,
  NODE_TYPES,
  fieldChoices,
  fieldDescriptors,
  fieldsForType,
  fieldsSchemaFor,
  nodeTypeIdSchema,
  nodeTypeLabel,
  sameFields,
} from './nodeTypes';
export type {
  NodeFamilyId,
  NodeFieldChoice,
  NodeFieldDescriptor,
  NodeFields,
  NodeTypeDefinition,
  NodeTypeId,
} from './nodeTypes';
export {
  FALLBACK_RELATION,
  RELATION_IDS,
  RELATIONS,
  allowedRelations,
  defaultRelation,
  isRelationAllowed,
  orient,
  relationDirection,
  relationIdSchema,
  relationLabel,
} from './relations';
export type {
  OrientableEdge,
  OrientedEdge,
  RelationDefinition,
  RelationEndpoint,
  RelationId,
  RelationPair,
} from './relations';
export {
  aiFeatureSchema,
  aiOriginSchema,
  aiProvenance,
  aiRationaleAlternativeSchema,
  aiRationaleSchema,
  extractedProvenance,
  extractorSchema,
  markEdited,
  provenanceSchema,
  researcherProvenance,
  unrecordedProvenance,
} from './provenance';
export type {
  AiOrigin,
  AiRationale,
  AiRationaleAlternative,
  Extractor,
  Provenance,
  ProvenanceOrigin,
} from './provenance';
export {
  ANALYSIS_COMPATIBILITY,
  APPROACH_DESIGN_COMPATIBILITY,
  DESIGN_INSTRUMENT_COMPATIBILITY,
  checkAnalysisVariablesCompatibility,
  isAnalysisParadigmCompatible,
  isApproachDesignCompatible,
  isDesignInstrumentCompatible,
} from './compatibility';
export type {
  AnalysisCompatibilitySpec,
  AnalysisFamily,
  ApproachParadigm,
  DesignCategory,
  InstrumentKind,
  LinkedVariableSpec,
  MeasurementLevel,
  VariableRole,
} from './compatibility';
export { STAGE_IDS, STAGES, stageIdSchema } from './stages';
export type { StageId } from './stages';
export { ASSESSMENT_SEVERITIES, OBSERVATION_ONLY_RULES, RULE_IDS, RULE_META } from './rules';
export type {
  AssessmentSeverity,
  DeterministicSeverity,
  GraphView,
  Issue,
  LibraryGraphView,
  LibraryInclusionStatus,
  Rule,
  RuleCategory,
  RuleId,
  RuleMeta,
} from './rules';
export { ENABLED_NODE_TYPE_IDS, ENABLED_RELATION_IDS, ENABLED_TYPES_BY_FAMILY, familyTypes } from './enabled';
export type { EnabledNodeTypeId, EnabledRelationId } from './enabled';
export { INTAKE_ANSWERS, intakeAnswerSchema, workspaceSchema } from './workspace';
export type { IntakeAnswer, Workspace } from './workspace';
