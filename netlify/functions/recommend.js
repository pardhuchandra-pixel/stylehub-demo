// This file runs on Netlify's servers, NOT in the visitor's browser.
// It holds the full product catalog + embeddings, and does all the
// "taste vector" math (quiz matching, click/buy nudging, ranking).
// The website only ever sends/receives small JSON — never the full catalog.

const PRODUCTS = require('./products-data.json');

const BUDGET_RANGES = { budget: [0, 1000], mid: [1000, 5000], premium: [5000, 999999] };

function cosineSimilarity(a, b) {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function averageVectors(vectors) {
  const dim = vectors[0].length;
  const avg = new Array(dim).fill(0);
  vectors.forEach(v => { for (let i = 0; i < dim; i++) avg[i] += v[i]; });
  for (let i = 0; i < dim; i++) avg[i] /= vectors.length;
  return avg;
}

function blendVector(oldVec, newVec, weight) {
  if (!oldVec) return newVec.slice();
  return oldVec.map((v, i) => v * (1 - weight) + newVec[i] * weight);
}

function vectorFromQuiz(category, budget, rating) {
  const [lo, hi] = BUDGET_RANGES[budget];
  const minRating = rating === 'good' ? 4.0 : 0;
  let matching = PRODUCTS.filter(p => p.category === category && p.initial_price >= lo && p.initial_price <= hi && p.rating >= minRating);
  if (matching.length < 3) matching = PRODUCTS.filter(p => p.category === category);
  return averageVectors(matching.map(p => p.embedding));
}

function topMatches(vector, excludeIds, topN) {
  excludeIds = excludeIds || [];
  const scored = PRODUCTS
    .filter(p => !excludeIds.includes(p.product_id))
    .map(p => ({
      product_id: p.product_id,
      title: p.title,
      category: p.category,
      rating: p.rating,
      initial_price: p.initial_price,
      final_price: p.final_price,
      first_image: p.first_image,
      sim: cosineSimilarity(vector, p.embedding)
    }));
  scored.sort((a, b) => b.sim - a.sim);
  return scored.slice(0, topN || 10);
}

exports.handler = async function (event) {
  const headers = { 'Content-Type': 'application/json' };

  try {
    const body = JSON.parse(event.body || '{}');
    const action = body.action;

    if (action === 'quiz') {
      // Guest answers the quiz — build a starting taste vector and return matches
      const vector = vectorFromQuiz(body.category, body.budget, body.rating);
      const matches = topMatches(vector, [], body.topN || 10);
      return { statusCode: 200, headers, body: JSON.stringify({ vector, matches }) };
    }

    if (action === 'nudge') {
      // A click or purchase happened — blend the product's fingerprint into the user's vector
      const product = PRODUCTS.find(p => p.product_id === body.productId);
      if (!product) return { statusCode: 404, headers, body: JSON.stringify({ error: 'Product not found' }) };
      const newVector = blendVector(body.currentVector, product.embedding, body.weight);
      const matches = topMatches(newVector, body.excludeIds || [], body.topN || 10);
      return { statusCode: 200, headers, body: JSON.stringify({ vector: newVector, matches, productTitle: product.title }) };
    }

    if (action === 'recommend') {
      // Just re-rank using an existing vector (e.g. after loading a saved profile)
      const matches = topMatches(body.vector, body.excludeIds || [], body.topN || 10);
      return { statusCode: 200, headers, body: JSON.stringify({ matches }) };
    }

    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Unknown action' }) };

  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
