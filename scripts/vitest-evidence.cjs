const fs=require('node:fs'),path=require('node:path');
const canonical=file=>path.resolve(file).replaceAll('\\','/').toLowerCase();
/** Validate native Vitest JSON. Its suite count includes nested describe blocks, not just files. */
function validateVitestReport(report,expected){
 const integer=value=>Number.isSafeInteger(value)&&value>=0;
 if(!report||report.success!==true||!Array.isArray(expected)||!expected.length||expected.length>5000||expected.some(file=>typeof file!=='string'||!path.isAbsolute(file))||!Array.isArray(report.testResults)||report.testResults.length!==expected.length)throw Error('Incomplete Vitest registry');
 const counts=['numTotalTestSuites','numPassedTestSuites','numFailedTestSuites','numPendingTestSuites','numTotalTests','numPassedTests','numFailedTests','numPendingTests','numTodoTests'];
 if(counts.some(key=>!integer(report[key]))||['numFailedTestSuites','numPendingTestSuites','numFailedTests','numPendingTests','numTodoTests'].some(key=>report[key]!==0)||report.numTotalTestSuites<expected.length||report.numPassedTestSuites!==report.numTotalTestSuites)throw Error('Vitest failures, omissions or incomplete counts');
 const snapshot=report.snapshot,fields=['added','filesAdded','filesRemoved','filesUnmatched','filesUpdated','matched','total','unchecked','unmatched','updated'];
 if(!snapshot||snapshot.failure!==false||snapshot.didUpdate!==false||fields.some(key=>!integer(snapshot[key]))||['added','filesAdded','filesRemoved','filesUnmatched','filesUpdated','unchecked','unmatched','updated'].some(key=>snapshot[key]!==0)||!Array.isArray(snapshot.filesRemovedList)||snapshot.filesRemovedList.length||!Array.isArray(snapshot.uncheckedKeysByFile)||snapshot.uncheckedKeysByFile.length)throw Error('Snapshot mutation or incomplete evidence');
 const names=new Set(expected.map(canonical)),seen=new Set();let passed=0;if(names.size!==expected.length)throw Error('Duplicate expected file');
 for(const file of report.testResults){
  if(typeof file.name!=='string'||!path.isAbsolute(file.name)||!names.has(canonical(file.name))||seen.has(canonical(file.name))||file.status!=='passed'||file.message!==''||!Array.isArray(file.assertionResults)||!file.assertionResults.length)throw Error('Vitest file mismatch or error');
  seen.add(canonical(file.name));
  for(const assertion of file.assertionResults){if(assertion.status!=='passed'||typeof assertion.fullName!=='string'||!assertion.fullName||!Array.isArray(assertion.failureMessages)||assertion.failureMessages.length)throw Error('Incomplete Vitest assertion');passed++;}
 }
 if(passed!==report.numPassedTests||passed!==report.numTotalTests)throw Error('Vitest assertion count mismatch');
 return {passed,files:seen.size,reportedSuites:report.numTotalTestSuites};
}
function vitestRegistry(repo){
 repo=path.resolve(repo);
 const files=[];let visited=0;
 function walk(directory,depth=0){if(depth>64)throw Error('Frontend registry depth');for(const entry of fs.readdirSync(directory,{withFileTypes:true})){if(++visited>20000||entry.isSymbolicLink())throw Error('Frontend registry boundary');const full=path.join(directory,entry.name);if(entry.isDirectory())walk(full,depth+1);else if(entry.isFile()&&/\.test\.tsx?$/.test(entry.name))files.push(full);}}
 walk(path.join(repo,'src'));return files.sort();
}
module.exports={validateVitestReport,vitestRegistry};
