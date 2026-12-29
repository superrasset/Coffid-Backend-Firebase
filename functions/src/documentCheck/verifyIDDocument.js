// Handles all logic for Traditional ID and New ID verification (recto/verso)

const {info: logInfo, error: logError} = require("firebase-functions/logger");
const { buildResult } = require('../utils/resultBuilder');

/**
 * Create or update verified document for ID based on which side was processed
 * Creates document with new ID after recto verification, updates it after verso verification
 */
async function updateVerifiedDocumentForID(userId, side, verificationResult, db, docId, documentType) {
  try {
    logInfo(`Updating verified document for user ${userId} - ${side} side processed`);

    let verifiedDocRef;
    let existingDoc;

    if (side === 'recto') {
      // For recto (first side), create a new document with auto-generated ID
      verifiedDocRef = db.collection('verifiedDocument').doc(); // Auto-generate new ID
      existingDoc = { exists: false }; // New document doesn't exist yet
    } else {
      // For verso (second side), find the existing document for this user and document type
      const querySnapshot = await db.collection('verifiedDocument')
        .where('userId', '==', userId)
        .where('documentType', '==', documentType)
        .orderBy('createdAt', 'desc')
        .limit(1)
        .get();
      
      if (!querySnapshot.empty) {
        const doc = querySnapshot.docs[0];
        verifiedDocRef = doc.ref;
        existingDoc = { exists: true, data: () => doc.data() };
      } else {
        // No partial document found, create new one with auto-generated ID
        verifiedDocRef = db.collection('verifiedDocument').doc();
        existingDoc = { exists: false };
      }
    }
    
    if (side === 'recto') {
      // For recto: only create verifiedDocument if validation passes
      if (!verificationResult.isValid) {
        logInfo(`Recto validation failed - verifiedDocument will NOT be created for user ${userId}`, {
          extractedData: verificationResult.extractedData,
          errors: verificationResult.ocrData?.errors
        });
        
        // Return status indicating no verifiedDocument was created
        return {
          isComplete: false,
          overallValid: false,
          documentId: null,
          reason: 'Recto validation failed - required fields missing'
        };
      }

      // Extract document-level fields from recto data
      const documentLevelFields = extractDocumentLevelFields(verificationResult.extractedData);

      // Recto validation passed - create new document with auto-generated ID
      await verifiedDocRef.set({
        userId,
        documentType: documentType, // Store document type at document level
        status: 'partial 1/3', // Step 1: Recto uploaded and validated
        // Document-level aggregated fields (populated from recto, updated with verso)
        ...documentLevelFields,
        uploadedDocuments: {
          recto: {
            ...verificationResult,
            extractedData: verificationResult.extractedData // Store extracted data here
          },
          rectoProcessedAt: new Date(),
          overallValid: false // Not complete yet, waiting for verso
        },
        createdAt: new Date()
      });
      logInfo(`Created new verified document with auto-generated ID ${verifiedDocRef.id} for user ${userId}`, {
        extractedData: verificationResult.extractedData, // Log extracted data
        status: 'partial 1/3'
      });
      
      // Return status for recto processing (not complete yet)
      return {
        isComplete: false,
        overallValid: false,
        documentId: verifiedDocRef.id
      };
    } 
    else if (side === 'verso') {
      // Second side (verso) processed - update existing document
      if (existingDoc.exists) {
        const existingData = existingDoc.data();
        const rectoResult = existingData.uploadedDocuments?.recto;
        
        if (rectoResult) {
          // Both sides now available - verso uploaded and validated
          const overallValid = rectoResult.isValid && verificationResult.isValid;
          
          // Extract additional document-level fields from verso data
          const updateFields = {
            status: 'partial 2/3', // Step 2: Both recto and verso uploaded
            'uploadedDocuments.verso': {
              ...verificationResult,
              extractedData: verificationResult.extractedData // Store extracted data here
            },
            'uploadedDocuments.versoProcessedAt': new Date(),
            'uploadedDocuments.overallValid': overallValid,
            'uploadedDocuments.bothSidesCompletedAt': new Date(),
            updatedAt: new Date(),
            // Add any missing document-level fields from verso
            ...createDocumentLevelUpdateFields(verificationResult.extractedData, existingData, 'verso')
          };

          await verifiedDocRef.update(updateFields);
          
          logInfo(`Both sides completed for document ${verifiedDocRef.id} - user ${userId}`, {
            rectoValid: rectoResult.isValid,
            versoValid: verificationResult.isValid,
            overallValid: overallValid,
            status: 'partial 2/3',
            rectoExtractedData: rectoResult.extractedData,
            versoExtractedData: verificationResult.extractedData
          });

          // Return completion status for both sides (waiting for video)
          return {
            isComplete: false, // Still waiting for video validation
            overallValid: overallValid,
            documentId: verifiedDocRef.id,
            bothSidesComplete: true
          };
        } else {
          // Verso processed before recto (unusual case)
          // Only update if verso validation passes (lenient validation)
          if (!verificationResult.isValid) {
            logInfo(`Verso validation failed - will not update existing document for user ${userId}`, {
              versoExtractedData: verificationResult.extractedData,
              errors: verificationResult.ocrData?.errors
            });
            
            // Return status indicating no update was made
            return {
              isComplete: false,
              overallValid: false,
              documentId: verifiedDocRef.id,
              reason: 'Verso validation failed'
            };
          }

          // Verso validation passed - update document
          const updateFields = {
            status: 'partial 1/3', // Still waiting for recto to complete
            'uploadedDocuments.verso': {
              ...verificationResult,
              extractedData: verificationResult.extractedData
            },
            'uploadedDocuments.versoProcessedAt': new Date(),
            'uploadedDocuments.overallValid': false,
            updatedAt: new Date(),
            // Add any document-level fields from verso data
            ...createDocumentLevelUpdateFields(verificationResult.extractedData, existingData, 'verso')
          };

          await verifiedDocRef.update(updateFields);
          logInfo(`Updated verified document ${verifiedDocRef.id} with verso data (recto pending) for user ${userId}`, {
            versoExtractedData: verificationResult.extractedData,
            status: 'partial 1/3'
          });
          
          // Return status for verso without recto (not complete)
          return {
            isComplete: false,
            overallValid: false,
            documentId: verifiedDocRef.id
          };
        }
      } else {
        // Verso processed but no partial document exists
        // This means either:
        // 1. Recto was rejected (didn't create verifiedDocument)
        // 2. Verso is being processed before recto
        
        if (!verificationResult.isValid) {
          logInfo(`Verso validation failed and no existing verifiedDocument found for user ${userId}`, {
            versoExtractedData: verificationResult.extractedData,
            reason: 'No verifiedDocument to update (likely recto was rejected)'
          });
          
          // Return status indicating no document created/updated
          return {
            isComplete: false,
            overallValid: false,
            documentId: null,
            reason: 'Verso failed and no existing verifiedDocument found'
          };
        }

        // Verso is valid but no existing document - this could be verso-first scenario
        // Create new document with verso data (waiting for recto)
        const documentLevelFields = extractDocumentLevelFields(verificationResult.extractedData);

        await verifiedDocRef.set({
          userId,
          documentType: documentType, // Store document type at document level
          status: 'partial 1/3', // Step 1: One side uploaded (verso first, waiting for recto)
          // Document-level aggregated fields (populated from verso, will be updated with recto)
          ...documentLevelFields,
          uploadedDocuments: {
            verso: {
              ...verificationResult,
              extractedData: verificationResult.extractedData
            },
            versoProcessedAt: new Date(),
            overallValid: false // Not complete yet, waiting for recto
          },
          createdAt: new Date()
        });
        logInfo(`Created new verified document with auto-generated ID ${verifiedDocRef.id} (verso first) for user ${userId}`, {
          versoExtractedData: verificationResult.extractedData,
          status: 'partial 1/3'
        });
        
        // Return status for verso-first processing (not complete)
        return {
          isComplete: false,
          overallValid: false,
          documentId: verifiedDocRef.id
        };
      }
    }

  } catch (error) {
    logError(`Error updating verified document for user ${userId}:`, {
      error: error.message,
      stack: error.stack,
      userId,
      side
    });
    throw error;
  }
}

/**
 * Helper function to extract document-level fields from OCR extracted data
 * @param {Object} extractedData - The extracted data from OCR
 * @returns {Object} - Document-level fields for aggregation
 */
function extractDocumentLevelFields(extractedData) {
  if (!extractedData) return {};
  
  return {
    documentNumber: extractedData.documentNumber || null,
    cardNumber: extractedData.cardAccessNumber || null,
    firstname: Array.isArray(extractedData.givenNames) && extractedData.givenNames.length > 0
      ? extractedData.givenNames[0].split(/[\s,]+/)[0] : null,
    lastname: extractedData.surname || null,
    birthDate: extractedData.birthDate || null,
    birthPlace: extractedData.birthPlace || null,
    issueDate: extractedData.issueDate || null,
    expiryDate: extractedData.expiryDate || null,
    sex: extractedData.sex || null,
    nationality: extractedData.nationality || null,
    MRZ1: extractedData.mrz1 || null,
    MRZ2: extractedData.mrz2 || null
  };
}

/**
 * Helper function to create update fields for document-level data
 * Only includes fields that are not null and not already present in existing data
 * For verso side: prioritizes issueDate and expiryDate (these should come from verso)
 * @param {Object} extractedData - The extracted data from OCR 
 * @param {Object} existingData - The existing document data
 * @param {string} side - The side being processed ('recto' or 'verso')
 * @returns {Object} - Update fields object for Firestore
 */
function createDocumentLevelUpdateFields(extractedData, existingData = {}, side = null) {
  const newFields = extractDocumentLevelFields(extractedData);
  const updateFields = {};
  
  // Only update fields that have values and are missing in existing data
  Object.keys(newFields).forEach(key => {
    if (newFields[key] && !existingData[key]) {
      updateFields[key] = newFields[key];
    }
  });
  
  // Special handling for verso side: always update issueDate and expiryDate from verso
  // These dates are more reliable from the verso side of French ID cards
  if (side === 'verso') {
    if (extractedData.issueDate) {
      updateFields.issueDate = extractedData.issueDate;
    }
    if (extractedData.expiryDate) {
      updateFields.expiryDate = extractedData.expiryDate;
    }
  }
  
  return updateFields;
}

/**
 * Update user data in users collection with verified document information
 * Updates firstname, lastname, and birthDate as arrays with value, origin, and updatedAt
 * @param {string} userId - The user ID
 * @param {Object} verifiedDocData - The verified document data
 * @param {Object} db - Firestore database instance
 */
async function updatePendingRequestFromVerifiedDocument(taskId, verifiedDocData, db) {
  try {
    // Read infoRequired from pendingRequest to filter result to what the client asked for
    const pendingDoc = await db.collection('pendingRequest').doc(taskId).get();
    const infoRequired = pendingDoc.exists ? (pendingDoc.data().infoRequired || []) : [];

    logInfo(`Updating pendingRequest ${taskId} from verified document`, {
      documentType: verifiedDocData.documentType,
      infoRequired,
    });

    const data = {
      firstname:   verifiedDocData.firstname   || null,
      lastname:    verifiedDocData.lastname    || null,
      birthDate:   verifiedDocData.birthDate   || null,
      nationality: verifiedDocData.nationality || null,
      sex:         verifiedDocData.sex         || null,
      mrz1:        verifiedDocData.MRZ1        || null,
      mrz2:        verifiedDocData.MRZ2        || null,
    };
    const result = buildResult(infoRequired, data, 'ocr');
    if (verifiedDocData.documentType) result.documentType = verifiedDocData.documentType;

    await db.collection('pendingRequest').doc(taskId).update({
      status: 'completed',
      verificationMethod: 'ocr',
      result,
      completedAt: new Date(),
    });

    logInfo(`pendingRequest ${taskId} marked as completed`, { result });

    return { success: true, result };

  } catch (error) {
    logError(`Error updating pendingRequest ${taskId}:`, {
      error: error.message,
      stack: error.stack,
      taskId,
      documentType: verifiedDocData.documentType
    });
    throw error;
  }
}

async function updateUserDataFromVerifiedDocument(userId, verifiedDocData, db) {
  try {
    logInfo(`Updating user data for user ${userId} from verified document`, {
      documentType: verifiedDocData.documentType,
      firstname: verifiedDocData.firstname,
      lastname: verifiedDocData.lastname,
      birthDate: verifiedDocData.birthDate
    });

    const userRef = db.collection('users').doc(userId);
    const userDoc = await userRef.get();
    const currentTime = new Date();
    const origin = verifiedDocData.documentType;
    const updateData = {};

    const createFieldEntry = (value) => ({ value, origin, updatedAt: currentTime });

    if (verifiedDocData.firstname) {
      const existingUser = userDoc.exists ? userDoc.data() : {};
      let existingFirstnames = existingUser.firstname || [];
      if (existingFirstnames.length > 0 && typeof existingFirstnames[0] === 'string') existingFirstnames = [];
      updateData.firstname = [...existingFirstnames, createFieldEntry(verifiedDocData.firstname)];
    }

    if (verifiedDocData.lastname) {
      const existingUser = userDoc.exists ? userDoc.data() : {};
      let existingLastnames = existingUser.lastname || [];
      if (existingLastnames.length > 0 && typeof existingLastnames[0] === 'string') existingLastnames = [];
      updateData.lastname = [...existingLastnames, createFieldEntry(verifiedDocData.lastname)];
    }

    if (verifiedDocData.birthDate) {
      const existingUser = userDoc.exists ? userDoc.data() : {};
      let existingBirthDates = existingUser.birthDate || [];
      if (existingBirthDates.length > 0 && typeof existingBirthDates[0] === 'string') existingBirthDates = [];
      updateData.birthDate = [...existingBirthDates, createFieldEntry(verifiedDocData.birthDate)];
    }

    if (Object.keys(updateData).length > 0) {
      updateData.updatedAt = currentTime;
      updateData.dataStatus = 'validated';
      if (!userDoc.exists) updateData.createdAt = currentTime;
      await userRef.set(updateData, { merge: true });
      logInfo(`Successfully updated user data for user ${userId}`, { updatedFields: Object.keys(updateData) });
      return { success: true, updatedFields: Object.keys(updateData).filter(k => k !== 'updatedAt' && k !== 'createdAt') };
    }

    return { success: true, updatedFields: [] };

  } catch (error) {
    logError(`Error updating user data for user ${userId}:`, { error: error.message, stack: error.stack });
    throw error;
  }
}

// Export the main processing function
module.exports = {
  updateVerifiedDocumentForID,
  updatePendingRequestFromVerifiedDocument,
  updateUserDataFromVerifiedDocument
};
