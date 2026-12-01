import test from 'node:test';
import assert from 'node:assert/strict';
import { collectNearbyPlaces } from '../nearby-store-model.mjs';

test('반경 내 검색 결과를 중복 제거해 거리순으로 반환한다', () => {
  const places = collectNearbyPlaces([
    { id: 'one', place_name: '가게 A', x: '126.95', y: '37.39', distance: '40' },
    { id: 'one', place_name: '가게 A', x: '126.95', y: '37.39', distance: '25' },
    { id: 'two', place_name: '가게 B', x: '126.95', y: '37.39', distance: '100' },
    { id: 'outside', place_name: '가게 C', x: '126.95', y: '37.39', distance: '101' },
    { id: 'invalid', place_name: '좌표 없음', distance: '20' },
  ], { lat: 37.39, lng: 126.95 }, 100);

  assert.deepEqual(places.map(({ place, distance }) => [place.id, distance]), [
    ['one', 25],
    ['two', 100],
  ]);
});

test('검색 거리값이 없으면 좌표로 선택 위치부터의 거리를 계산한다', () => {
  const [nearby] = collectNearbyPlaces([
    { id: 'nearby', place_name: '가게', x: '126.951', y: '37.39' },
    { id: 'invalid', place_name: '좌표 없음' },
  ], { lat: 37.39, lng: 126.95 }, 1000);

  assert.equal(nearby.place.id, 'nearby');
  assert.ok(nearby.distance > 80 && nearby.distance < 90);
});
