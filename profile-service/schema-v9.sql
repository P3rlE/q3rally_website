ALTER TABLE paintshop_designs ADD COLUMN stripe_pattern TEXT NOT NULL DEFAULT 'twin';
UPDATE paintshop_designs SET stripe_pattern = stripes WHERE stripes IN ('single', 'twin');
