CREATE TABLE vital_histograms (
  day integer NOT NULL,
  page text NOT NULL CHECK (page IN ('home', 'article', 'other')),
  device text NOT NULL CHECK (device IN ('mobile', 'desktop')),
  metric text NOT NULL CHECK (metric IN ('lcp', 'cls', 'interaction')),
  bucket integer NOT NULL CHECK (bucket >= 0),
  count integer NOT NULL CHECK (count > 0),
  PRIMARY KEY (day, page, device, metric, bucket)
);
