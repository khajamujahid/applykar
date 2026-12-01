-- Drop recruiter/sourcer/talent titles from title_relevant (idempotent).
UPDATE jobs
SET title_relevant = (
  title !~* '\y(intern|internship|co-?op)\y'
  AND title !~* '\y(investment banking|summer analyst|financial analyst|mechanical|civil engineer|structural engineer|sales engineer|hardware|firmware|sourcer|recruiter|recruiting|talent acquisition|talent partner|talent sourcer)\y'
  AND (title !~* '\y(cnc|machinist|machine shop|shop technician|hvac|cdl|truck driver|registered nurse|\yrn\y|cna|sales associate|account executive|sales engineer|cashier|warehouse associate|barber|cook|server|investment banking|summer analyst|financial analyst|mechanical|civil engineer|structural engineer|hardware|firmware)\y'
       OR title ~* '\y(software|data|python|backend|machine[- ]learning)\y')
  AND title ~* '\y(software|developer|fullstack|full[- ]stack|front[- ]end|frontend|backend|back[- ]end|python|data[- ](?:engineer|analyst|scientist|warehouse|platform|analytics|architect)|analytics|machine[- ]learning|\yml\y|artificial intelligence|devops|sre|site reliability|platform[- ]engineer|cloud[- ](?:engineer|architect|developer)|infrastructure[- ]engineer|etl|spark|kafka|postgres|kubernetes|dbt|snowflake|databricks|golang|typescript|node\.?js)\y'
)
WHERE title_relevant IS DISTINCT FROM (
  title !~* '\y(intern|internship|co-?op)\y'
  AND title !~* '\y(investment banking|summer analyst|financial analyst|mechanical|civil engineer|structural engineer|sales engineer|hardware|firmware|sourcer|recruiter|recruiting|talent acquisition|talent partner|talent sourcer)\y'
  AND (title !~* '\y(cnc|machinist|machine shop|shop technician|hvac|cdl|truck driver|registered nurse|\yrn\y|cna|sales associate|account executive|sales engineer|cashier|warehouse associate|barber|cook|server|investment banking|summer analyst|financial analyst|mechanical|civil engineer|structural engineer|hardware|firmware)\y'
       OR title ~* '\y(software|data|python|backend|machine[- ]learning)\y')
  AND title ~* '\y(software|developer|fullstack|full[- ]stack|front[- ]end|frontend|backend|back[- ]end|python|data[- ](?:engineer|analyst|scientist|warehouse|platform|analytics|architect)|analytics|machine[- ]learning|\yml\y|artificial intelligence|devops|sre|site reliability|platform[- ]engineer|cloud[- ](?:engineer|architect|developer)|infrastructure[- ]engineer|etl|spark|kafka|postgres|kubernetes|dbt|snowflake|databricks|golang|typescript|node\.?js)\y'
);