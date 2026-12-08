CREATE RANGE INDEX `gene_symbol` FOR (n:`Gene`) ON (n.`symbol`);
CREATE RANGE INDEX `gt_target` FOR (n:`GroundTruth`) ON (n.`target`);
CREATE RANGE INDEX `pathway_name` FOR (n:`Pathway`) ON (n.`name`);
CREATE RANGE INDEX `run_group` FOR (n:`Run`) ON (n.`group`);
CREATE RANGE INDEX `run_id` FOR (n:`Run`) ON (n.`run_id`);
