const { onRequest } = require('firebase-functions/v2/https');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { defineSecret } = require('firebase-functions/params');
const crypto = require('crypto');
const { validateLogo, validatePrimaryColor } = require('./brandingValidation');
const { buildLogoVariants } = require('./brandingImages');

// Secret partagé pour authentifier les appels depuis coffid-business
const INTERNAL_API_SECRET = defineSecret('INTERNAL_API_SECRET');

/**
 * Middleware pour vérifier le secret partagé
 * Utilisé pour sécuriser les APIs internes (storeApiKey, revokeApiKey)
 */
function verifyInternalSecret(req, res) {
  return new Promise((resolve, reject) => {
    const authHeader = req.headers['authorization'];
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing Authorization header' });
      reject(new Error('Missing Authorization header'));
      return;
    }

    const token = authHeader.substring(7); // Remove 'Bearer '
    
    if (token !== INTERNAL_API_SECRET.value()) {
      console.error('❌ Invalid internal secret');
      res.status(403).json({ error: 'Forbidden: Invalid internal secret' });
      reject(new Error('Invalid internal secret'));
      return;
    }

    console.log('✅ Internal secret validated');
    resolve();
  });
}

/**
 * API interne pour stocker une nouvelle API Key
 * Appelée par coffid-business lors de la création d'une clé
 * 
 * POST /storeApiKey
 * Headers: Authorization: Bearer <INTERNAL_API_SECRET>
 * Body: {
 *   api_key_hash: "sha256_hash",
 *   customer_id: "cus_xxx",
 *   subscription_id: "sub_xxx",
 *   organization_id: "org_xxx",
 *   organization_name: "Acme Corp",
 *   display_name: "Acme - Production API",
 *   scopes: ["identity:generate", "identity:status"],
 *   metadata: {...}
 * }
 * 
 * Response: {
 *   success: true,
 *   key_id: "key_abc123"
 * }
 */
const storeApiKey = onRequest(
  { 
    cors: true,
    secrets: [INTERNAL_API_SECRET]
  }, 
  async (req, res) => {
    try {
      // Vérifier la méthode HTTP
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed. Use POST.' });
      }

      // Vérifier le secret interne
      await verifyInternalSecret(req, res);

      // Extraire les données du body
      const {
        api_key_hash,
        customer_id,
        subscription_id,
        organization_id,
        organization_name,
        display_name,
        scopes,
        metadata
      } = req.body;

      // Validation des champs requis
      if (!api_key_hash) {
        return res.status(400).json({ error: 'Missing required field: api_key_hash' });
      }
      if (!customer_id) {
        return res.status(400).json({ error: 'Missing required field: customer_id' });
      }
      if (!organization_id) {
        return res.status(400).json({ error: 'Missing required field: organization_id' });
      }
      if (!organization_name) {
        return res.status(400).json({ error: 'Missing required field: organization_name' });
      }

      console.log('📝 Storing API key for organization:', organization_name);

      // Vérifier que le hash n'existe pas déjà
      const db = getFirestore();
      const existingKey = await db.collection('apiKeys')
        .where('hash', '==', api_key_hash)
        .limit(1)
        .get();

      if (!existingKey.empty) {
        console.warn('⚠️ API key hash already exists');
        return res.status(409).json({ 
          error: 'API key already exists',
          key_id: existingKey.docs[0].id
        });
      }

      // Créer le document dans Firestore
      const keyDoc = await db.collection('apiKeys').add({
        hash: api_key_hash,
        customer_id: customer_id,
        subscription_id: subscription_id || null,
        organization_id: organization_id,
        organization_name: organization_name,
        display_name: display_name || organization_name, // Fallback sur organization_name si non fourni
        scopes: scopes || ['identity:generate', 'identity:status', 'status:read'], // Scopes par défaut
        status: 'active',
        created_at: new Date(),
        last_used_at: null,
        revoked_at: null,
        metadata: metadata || {}
      });

      console.log('✅ API key stored successfully with ID:', keyDoc.id);

      res.status(201).json({
        success: true,
        key_id: keyDoc.id,
        created_at: new Date().toISOString()
      });

    } catch (error) {
      console.error('❌ Error storing API key:', error);
      
      // Si l'erreur vient de la vérification du secret, ne pas répondre à nouveau
      if (error.message === 'Invalid internal secret' || error.message === 'Missing Authorization header') {
        return;
      }
      
      res.status(500).json({ 
        error: 'Internal server error',
        message: error.message 
      });
    }
  }
);

/**
 * API interne pour révoquer une API Key
 * Appelée par coffid-business lors de la révocation d'une clé
 * 
 * POST /revokeApiKey
 * Headers: Authorization: Bearer <INTERNAL_API_SECRET>
 * Body: {
 *   api_key_hash: "sha256_hash"  // OU
 *   key_id: "key_abc123"
 * }
 * 
 * Response: {
 *   success: true,
 *   revoked_at: "2026-04-25T10:30:00Z"
 * }
 */
const revokeApiKey = onRequest(
  { 
    cors: true,
    secrets: [INTERNAL_API_SECRET]
  }, 
  async (req, res) => {
    try {
      // Vérifier la méthode HTTP
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed. Use POST.' });
      }

      // Vérifier le secret interne
      await verifyInternalSecret(req, res);

      // Extraire les données du body
      const { api_key_hash, key_id } = req.body;

      // Validation : au moins un des deux doit être fourni
      if (!api_key_hash && !key_id) {
        return res.status(400).json({ 
          error: 'Missing required field: provide either api_key_hash or key_id' 
        });
      }

      console.log('🔒 Revoking API key...');

      const db = getFirestore();
      let keyDoc = null;

      // Chercher la clé par hash ou par ID
      if (key_id) {
        const doc = await db.collection('apiKeys').doc(key_id).get();
        if (doc.exists) {
          keyDoc = doc;
        }
      } else if (api_key_hash) {
        const snapshot = await db.collection('apiKeys')
          .where('hash', '==', api_key_hash)
          .limit(1)
          .get();
        
        if (!snapshot.empty) {
          keyDoc = snapshot.docs[0];
        }
      }

      // Si la clé n'existe pas
      if (!keyDoc) {
        console.warn('⚠️ API key not found');
        return res.status(404).json({ error: 'API key not found' });
      }

      const keyData = keyDoc.data();

      // Si déjà révoquée
      if (keyData.status === 'revoked') {
        console.log('ℹ️ API key already revoked');
        return res.status(200).json({
          success: true,
          message: 'API key was already revoked',
          revoked_at: keyData.revoked_at.toDate().toISOString()
        });
      }

      // Révoquer la clé
      const revokedAt = new Date();
      await db.collection('apiKeys').doc(keyDoc.id).update({
        status: 'revoked',
        revoked_at: revokedAt
      });

      console.log('✅ API key revoked successfully:', keyDoc.id);

      // Branding is only used by active keys: drop its files (non-blocking)
      deleteBrandingFiles(keyDoc.id)
        .catch((err) => console.error('Failed to delete branding files:', err));

      res.status(200).json({
        success: true,
        key_id: keyDoc.id,
        revoked_at: revokedAt.toISOString()
      });

    } catch (error) {
      console.error('❌ Error revoking API key:', error);
      
      // Si l'erreur vient de la vérification du secret, ne pas répondre à nouveau
      if (error.message === 'Invalid internal secret' || error.message === 'Missing Authorization header') {
        return;
      }
      
      res.status(500).json({ 
        error: 'Internal server error',
        message: error.message 
      });
    }
  }
);

const BRANDING_PREFIX = 'branding';

/**
 * Deletes every branding file stored for an API key.
 * @param {string} keyId
 */
async function deleteBrandingFiles(keyId) {
  const bucket = getStorage().bucket();
  await bucket.deleteFiles({ prefix: `${BRANDING_PREFIX}/${keyId}/` });
}

/**
 * Builds the logo variants (see brandingImages.js) and uploads them in a new
 * folder. Download URLs are token based, so they do not depend on Storage rules.
 * @param {string} keyId
 * @param {Buffer} input - validated PNG or JPEG
 * @returns {Promise<{folder: string, lg: Object, sm: Object}>}
 */
async function uploadLogoVariants(keyId, input) {
  const bucket = getStorage().bucket();
  const variants = await buildLogoVariants(input);
  // A new folder on each upload busts browser and CDN caches
  const folder = `${BRANDING_PREFIX}/${keyId}/${Date.now()}`;

  const uploaded = { folder };
  for (const [name, variant] of Object.entries(variants)) {
    const path = `${folder}/${name}.webp`;
    const token = crypto.randomUUID();
    await bucket.file(path).save(variant.buffer, {
      resumable: false,
      metadata: {
        contentType: 'image/webp',
        cacheControl: 'public, max-age=31536000, immutable',
        metadata: { firebaseStorageDownloadTokens: token },
      },
    });
    uploaded[name] = {
      url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/` +
        `${encodeURIComponent(path)}?alt=media&token=${token}`,
      width: variant.width,
      height: variant.height,
    };
  }
  return uploaded;
}

/**
 * API interne pour mettre à jour la personnalisation (logo + couleur) d'une API Key
 * Appelée par coffid-business depuis le dashboard
 *
 * POST /updateApiKeyBranding
 * Headers: Authorization: Bearer <INTERNAL_API_SECRET>
 * Body: {
 *   key_id: "key_abc123",            // requis
 *   organization_id: "org_xxx",      // requis, doit correspondre à la clé
 *   logo_base64: "..." | null,       // absent = inchangé, null = supprimer
 *   primary_color: "#1E2D78" | null  // absent = inchangé, null = supprimer
 * }
 *
 * Response: {
 *   success: true,
 *   branding: {
 *     logo_url: string | null,        // variante "lg" (web app)
 *     logo_small_url: string | null,  // variante "sm" (dashboard)
 *     logo_width: number | null,      // dimensions de la variante "lg"
 *     logo_height: number | null,
 *     primary_color: string | null
 *   }
 * }
 */
const updateApiKeyBranding = onRequest(
  {
    cors: true,
    secrets: [INTERNAL_API_SECRET],
    memory: '512MiB',
  },
  async (req, res) => {
    try {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed. Use POST.' });
      }

      await verifyInternalSecret(req, res);

      const body = req.body || {};
      const { key_id, organization_id } = body;
      const hasLogo = Object.prototype.hasOwnProperty.call(body, 'logo_base64');
      const hasColor = Object.prototype.hasOwnProperty.call(body, 'primary_color');

      if (!key_id) {
        return res.status(400).json({ error: 'Missing required field: key_id' });
      }
      if (!organization_id) {
        return res.status(400).json({ error: 'Missing required field: organization_id' });
      }
      if (!hasLogo && !hasColor) {
        return res.status(400).json({ error: 'Nothing to update: provide logo_base64 and/or primary_color' });
      }

      // Validate everything before writing anything
      let logo = null;
      if (hasLogo && body.logo_base64 !== null) {
        logo = validateLogo(body.logo_base64);
        if (!logo.ok) {
          return res.status(400).json({ error: 'invalid_logo', message: logo.error });
        }
      }
      let color = null;
      if (hasColor && body.primary_color !== null) {
        color = validatePrimaryColor(body.primary_color);
        if (!color.ok) {
          return res.status(400).json({ error: 'invalid_color', message: color.error });
        }
      }

      const db = getFirestore();
      const keyRef = db.collection('apiKeys').doc(key_id);
      const keySnap = await keyRef.get();

      if (!keySnap.exists) {
        return res.status(404).json({ error: 'API key not found' });
      }
      const keyData = keySnap.data();
      if (keyData.organization_id !== organization_id) {
        console.error('❌ Branding update refused: organization mismatch for key', key_id);
        return res.status(403).json({ error: 'API key does not belong to this organization' });
      }
      if (keyData.status !== 'active') {
        return res.status(409).json({ error: 'API key is not active' });
      }

      const previous = keyData.branding || {};
      const update = { 'branding.updated_at': FieldValue.serverTimestamp() };
      const logoFields = {
        logo_url: previous.logo_url || null,
        logo_small_url: previous.logo_small_url || null,
        logo_width: previous.logo_width || null,
        logo_height: previous.logo_height || null,
        logo_folder: previous.logo_folder || null,
      };
      const oldLogoFolder = logoFields.logo_folder;

      if (hasLogo) {
        if (logo) {
          const uploaded = await uploadLogoVariants(key_id, logo.buffer);
          Object.assign(logoFields, {
            logo_url: uploaded.lg.url,
            logo_small_url: uploaded.sm.url,
            logo_width: uploaded.lg.width,
            logo_height: uploaded.lg.height,
            logo_folder: uploaded.folder,
          });
        } else {
          Object.assign(logoFields, {
            logo_url: null,
            logo_small_url: null,
            logo_width: null,
            logo_height: null,
            logo_folder: null,
          });
        }
        for (const [field, value] of Object.entries(logoFields)) {
          update[`branding.${field}`] = value;
        }
      }

      let primaryColor = previous.primary_color || null;
      if (hasColor) {
        primaryColor = color ? color.color : null;
        update['branding.primary_color'] = primaryColor;
      }

      await keyRef.update(update);

      // Remove the replaced logo only once Firestore points to the new one
      if (hasLogo && oldLogoFolder) {
        getStorage().bucket().deleteFiles({ prefix: `${oldLogoFolder}/` })
          .catch((err) => console.error('Failed to delete previous logo:', err));
      }

      console.log('✅ Branding updated for key:', key_id);

      res.status(200).json({
        success: true,
        key_id,
        branding: {
          logo_url: logoFields.logo_url,
          logo_small_url: logoFields.logo_small_url,
          logo_width: logoFields.logo_width,
          logo_height: logoFields.logo_height,
          primary_color: primaryColor,
        },
      });
    } catch (error) {
      console.error('❌ Error updating API key branding:', error);

      if (error.message === 'Invalid internal secret' || error.message === 'Missing Authorization header') {
        return;
      }

      res.status(500).json({
        error: 'Internal server error',
        message: error.message,
      });
    }
  }
);

module.exports = {
  storeApiKey,
  revokeApiKey,
  updateApiKeyBranding
};
