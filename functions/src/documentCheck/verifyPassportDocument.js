const {info: logInfo, error: logError} = require("firebase-functions/logger");

/**
 * Create verified document for passport (Step 1 - partial 1/2 status)
 * Always creates a new verifiedDocument for each passport upload
 */
async function createVerifiedPassportDocument(userId, verificationResult, db) {
  try {
    logInfo(`Creating new verified passport document for user ${userId}`);

    // Always create a new document for passport verification
    const verifiedDocRef = db.collection('verifiedDocument').doc();
    
    const status = verificationResult.isValid ? 'partial 1/2' : 'rejected';
    
    // Extract document-level fields from passport data
    const documentLevelFields = extractDocumentLevelFields(verificationResult.extractedData);
    
    await verifiedDocRef.set({
      userId,
      documentType: 'Passport',
      status: status, // Top-level status field
      uploadedDocuments: {
        passport: verificationResult,
        processedAt: new Date(),
        overallValid: verificationResult.isValid
      },
      // Document-level aggregated fields
      ...documentLevelFields,
      createdAt: new Date()
    });
    
    logInfo(`Created new verified document with auto-generated ID ${verifiedDocRef.id} for passport - user ${userId}`, {
      status: status,
      isValid: verificationResult.isValid,
      documentLevelFields: Object.keys(documentLevelFields),
      freshDocument: true
    });

    return { documentId: verifiedDocRef.id };

  } catch (error) {
    logError(`Error creating verified passport document for user ${userId}:`, {
      error: error.message,
      stack: error.stack,
      userId
    });
    throw error;
  }
}

/**
 * Get passport number length based on nationality
 * @param {string} nationality - The nationality from the passport
 * @returns {number} - Number of characters to extract from passport number
 */
function getPassportNumberLength(nationality) {
  if (!nationality) return 9; // Default length
  
  const nationalityLower = nationality.toLowerCase();
  
  // Mapping of nationalities to passport number lengths
  const lengthMapping = {
    'française': 9,
    'francaise': 9,
    'french': 9,
    'france': 9,
    'belge': 8,
    'belgian': 8,
    'belgium': 8,
    'belgique': 8,
    'suisse': 8,
    'swiss': 8,
    'switzerland': 8,
    'allemande': 9,
    'german': 9,
    'germany': 9,
    'allemagne': 9,
    'italienne': 9,
    'italian': 9,
    'italy': 9,
    'italie': 9,
    'espagnole': 9,
    'spanish': 9,
    'spain': 9,
    'espagne': 9,
    'britannique': 9,
    'british': 9,
    'royaume-uni': 9,
    'united kingdom': 9,
    'uk': 9,
    'américaine': 9,
    'american': 9,
    'etats-unis': 9,
    'united states': 9,
    'usa': 9,
    'canadienne': 8,
    'canadian': 8,
    'canada': 8,
    'australienne': 8,
    'australian': 8,
    'australia': 8,
    'australie': 8,
    'chinoise': 9,
    'chinese': 9,
    'china': 9,
    'chine': 9,
    'japonaise': 9,
    'japanese': 9,
    'japan': 9,
    'japon': 9
  };
  
  return lengthMapping[nationalityLower] || 9; // Default to 9 if nationality not found
}

/**
 * Extract document-level fields from passport data
 * Similar to ID document extraction
 */
function extractDocumentLevelFields(extractedData) {
  const documentFields = {};
  
  // Map passport fields to document-level fields
  if (extractedData?.passportNumber) {
    // Determine how many characters to take based on nationality
    const nationality = extractedData?.nationality;
    const passportLength = getPassportNumberLength(nationality);
    documentFields.passportNumber = extractedData.passportNumber.substring(0, passportLength);
    
    logInfo(`Passport number truncated based on nationality:`, {
      nationality: nationality,
      originalLength: extractedData.passportNumber.length,
      truncatedLength: passportLength,
      originalNumber: extractedData.passportNumber,
      truncatedNumber: documentFields.passportNumber
    });
  }
  
  if (extractedData?.surname) {
    documentFields.lastname = extractedData.surname;
  }
  
  if (extractedData?.givenNames && extractedData.givenNames.length > 0) {
    // Take only the first part of the first given name (before space or comma)
    const firstGivenName = extractedData.givenNames[0];
    documentFields.firstname = firstGivenName.split(/[\s,]+/)[0];
  }
  
  if (extractedData?.birthDate) {
    documentFields.birthDate = extractedData.birthDate;
  }
  
  if (extractedData?.birthPlace) {
    documentFields.birthPlace = extractedData.birthPlace;
  }
  
  if (extractedData?.issueDate) {
    documentFields.issueDate = extractedData.issueDate;
  }
  
  if (extractedData?.expiryDate) {
    documentFields.expiryDate = extractedData.expiryDate;
  }
  
  if (extractedData?.mrz1) {
    documentFields.MRZ1 = extractedData.mrz1;
  }
  
  if (extractedData?.mrz2) {
    documentFields.MRZ2 = extractedData.mrz2;
  }
  
  if (extractedData?.nationality) {
    documentFields.nationality = extractedData.nationality;
  }
  
  if (extractedData?.countryOfIssue) {
    documentFields.countryOfIssue = extractedData.countryOfIssue;
  }
  
  logInfo(`Extracted document-level fields for passport:`, {
    fields: Object.keys(documentFields),
    hasPassportNumber: !!documentFields.passportNumber,
    hasPersonalInfo: !!(documentFields.firstname && documentFields.lastname)
  });
  
  return documentFields;
}

// Export the main processing functions
module.exports = {
  createVerifiedPassportDocument,
  extractDocumentLevelFields,
  getPassportNumberLength
};
