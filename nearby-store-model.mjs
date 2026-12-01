function distanceFromCenter(place, center) {
  const reportedDistance = Number(place.distance);
  if (place.distance !== undefined && place.distance !== null && place.distance !== '' &&
      Number.isFinite(reportedDistance) && reportedDistance >= 0) {
    return reportedDistance;
  }

  const latitude = Number(place.y);
  const longitude = Number(place.x);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return Infinity;

  const toRadians = degrees => degrees * Math.PI / 180;
  const deltaLatitude = toRadians(latitude - center.lat);
  const deltaLongitude = toRadians(longitude - center.lng);
  const latitudeRadians = toRadians(center.lat);
  const placeLatitudeRadians = toRadians(latitude);
  const haversine = Math.sin(deltaLatitude / 2) ** 2 +
    Math.cos(latitudeRadians) * Math.cos(placeLatitudeRadians) *
    Math.sin(deltaLongitude / 2) ** 2;
  const boundedHaversine = Math.min(1, Math.max(0, haversine));
  return 6371008.8 * 2 * Math.atan2(
    Math.sqrt(boundedHaversine),
    Math.sqrt(1 - boundedHaversine),
  );
}

function placeKey(place) {
  return place.id || place.place_url || `${place.place_name}:${place.x}:${place.y}`;
}

export function collectNearbyPlaces(places, center, radius) {
  const uniquePlaces = new Map();
  places.forEach(place => {
    if (!Number.isFinite(Number(place.y)) || !Number.isFinite(Number(place.x))) return;
    const distance = distanceFromCenter(place, center);
    if (distance > radius) return;

    const key = placeKey(place);
    const existing = uniquePlaces.get(key);
    if (!existing || distance < existing.distance) {
      uniquePlaces.set(key, { place, distance });
    }
  });
  return [...uniquePlaces.values()].sort((left, right) => left.distance - right.distance);
}
