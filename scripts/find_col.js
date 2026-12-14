const path = require('path');
const { executeReadOnlyQuery } = require(path.join(__dirname, '../server/config/db'));

async function main() {
  try {
    const cols = await executeReadOnlyQuery(`
      SELECT COLUMN_NAME, DATA_TYPE 
      FROM INFORMATION_SCHEMA.COLUMNS 
      WHERE TABLE_NAME = 'OTD_Report'
      ORDER BY ORDINAL_POSITION;
    `);
    console.log('Columns in OTD_Report (' + cols.length + '):');
    cols.forEach(c => console.log(`  - ${c.COLUMN_NAME} (${c.DATA_TYPE})`));

    const sample = await executeReadOnlyQuery(`SELECT TOP 1 * FROM OTD_Report;`);
    console.log('\nSample keys:', Object.keys(sample[0]));

    // Check columns matching 'taken' or 'by' or 'order' or 'ranjit'
    const matchingCols = await executeReadOnlyQuery(`
      SELECT TABLE_NAME, COLUMN_NAME 
      FROM INFORMATION_SCHEMA.COLUMNS 
      WHERE COLUMN_NAME LIKE '%taken%' 
         OR COLUMN_NAME LIKE '%order_by%' 
         OR COLUMN_NAME LIKE '%ordby%'
         OR COLUMN_NAME LIKE '%order_taken%'
         OR COLUMN_NAME LIKE '%taken_by%';
    `);
    console.log('\nMatching columns across DB:');
    matchingCols.forEach(m => console.log(`  - ${m.TABLE_NAME}.${m.COLUMN_NAME}`));

    // Search for RANJIT in database tables
    const ranjitCheck = await executeReadOnlyQuery(`
      SELECT TOP 5 refno, Designno, Merchandiser 
      FROM OTD_Report 
      WHERE Merchandiser LIKE '%RANJIT%' OR Merchandiser LIKE '%DHESIGAN%';
    `);
    console.log('\nCheck in OTD_Report Merchandiser:');
    console.log(ranjitCheck);

  } catch(err) {
    console.error('Script Error:', err);
  } finally {
    process.exit(0);
  }
}

main();
