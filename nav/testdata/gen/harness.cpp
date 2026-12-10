// Golden generator for the Go port of recastnavigation (nav/recast, nav/detour,
// nav/crowd).
//
// Builds navmeshes with the upstream C++ library and dumps intermediate and
// final results as JSON so the Go tests can compare against them.
// See gen.sh for how to build and run it.

#include <chrono>
#include <cstdarg>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "Recast.h"
#include "DetourNavMesh.h"
#include "DetourNavMeshBuilder.h"
#include "DetourNavMeshQuery.h"
#include "DetourCommon.h"
#include "DetourCrowd.h"
#include "DetourObstacleAvoidance.h"

// ---------------------------------------------------------------- input

struct Mesh
{
	std::vector<float> verts;
	std::vector<int> tris;
};

static bool loadObj(const char* path, Mesh& m)
{
	FILE* f = fopen(path, "rb");
	if (!f) return false;
	char line[4096];
	while (fgets(line, sizeof(line), f))
	{
		if (line[0] == 'v' && line[1] == ' ')
		{
			float x, y, z;
			if (sscanf(line + 2, "%f %f %f", &x, &y, &z) == 3)
			{
				m.verts.push_back(x);
				m.verts.push_back(y);
				m.verts.push_back(z);
			}
		}
		else if (line[0] == 'f' && line[1] == ' ')
		{
			int face[64];
			int nv = 0;
			char* p = line + 2;
			while (*p && nv < 64)
			{
				while (*p == ' ' || *p == '\t') p++;
				if (!*p || *p == '\n' || *p == '\r') break;
				int vi = atoi(p);
				if (vi < 0) vi = (int)(m.verts.size() / 3) + vi; else vi -= 1;
				face[nv++] = vi;
				while (*p && *p != ' ' && *p != '\t' && *p != '\n' && *p != '\r') p++;
			}
			for (int i = 2; i < nv; ++i)
			{
				m.tris.push_back(face[0]);
				m.tris.push_back(face[i - 1]);
				m.tris.push_back(face[i]);
			}
		}
	}
	fclose(f);
	return true;
}

// Voxel spans: one line per span "x z y0 y1" in voxel units.
struct VoxelSpan { int x, z, y0, y1; };
struct Voxels
{
	int w, d;
	float size;   // xz size of a voxel
	float height; // y size of a voxel
	std::vector<VoxelSpan> spans;
};

static bool loadVoxels(const char* path, Voxels& v)
{
	FILE* f = fopen(path, "rb");
	if (!f) return false;
	if (fscanf(f, "voxels %d %d %f %f", &v.w, &v.d, &v.size, &v.height) != 4) { fclose(f); return false; }
	VoxelSpan s;
	while (fscanf(f, "%d %d %d %d", &s.x, &s.z, &s.y0, &s.y1) == 4)
		v.spans.push_back(s);
	fclose(f);
	return true;
}

// Turns voxel spans into triangles: top, bottom (if y0 > 0) and four side
// quads per span, no culling. Must match voxelTriangles in the Go tests.
static void voxelTriangles(const Voxels& v, Mesh& m)
{
	for (size_t i = 0; i < v.spans.size(); ++i)
	{
		const VoxelSpan& s = v.spans[i];
		const float x0 = s.x * v.size, x1 = (s.x + 1) * v.size;
		const float z0 = s.z * v.size, z1 = (s.z + 1) * v.size;
		const float y0 = s.y0 * v.height, y1 = s.y1 * v.height;
		const float quads[6][4][3] = {
			{{x0, y1, z0}, {x0, y1, z1}, {x1, y1, z1}, {x1, y1, z0}},
			{{x0, y0, z0}, {x1, y0, z0}, {x1, y0, z1}, {x0, y0, z1}},
			{{x0, y0, z0}, {x0, y1, z0}, {x1, y1, z0}, {x1, y0, z0}},
			{{x1, y0, z1}, {x1, y1, z1}, {x0, y1, z1}, {x0, y0, z1}},
			{{x0, y0, z1}, {x0, y1, z1}, {x0, y1, z0}, {x0, y0, z0}},
			{{x1, y0, z0}, {x1, y1, z0}, {x1, y1, z1}, {x1, y0, z1}},
		};
		for (int q = 0; q < 6; ++q)
		{
			if (q == 1 && s.y0 == 0) continue;
			const int base = (int)m.verts.size() / 3;
			for (int k = 0; k < 4; ++k)
				for (int c = 0; c < 3; ++c)
					m.verts.push_back(quads[q][k][c]);
			m.tris.push_back(base); m.tris.push_back(base + 1); m.tris.push_back(base + 2);
			m.tris.push_back(base); m.tris.push_back(base + 2); m.tris.push_back(base + 3);
		}
	}
}

// ---------------------------------------------------------------- json

static FILE* out;

static void jf(float v) { if (v != v) fputs("null", out); else fprintf(out, "%.9g", v); }

template<class T> static void jIntArr(const T* a, int n)
{
	fputc('[', out);
	for (int i = 0; i < n; ++i) { if (i) fputc(',', out); fprintf(out, "%d", (int)a[i]); }
	fputc(']', out);
}
static void jUintArr(const unsigned int* a, int n)
{
	fputc('[', out);
	for (int i = 0; i < n; ++i) { if (i) fputc(',', out); fprintf(out, "%u", a[i]); }
	fputc(']', out);
}
static void jFloatArr(const float* a, int n)
{
	fputc('[', out);
	for (int i = 0; i < n; ++i) { if (i) fputc(',', out); jf(a[i]); }
	fputc(']', out);
}

// ---------------------------------------------------------------- build

enum Partition { PART_WATERSHED, PART_MONOTONE, PART_LAYERS };

struct Scenario
{
	const char* name;
	const char* input;   // obj path or voxel path
	int kind;            // 0: obj triangles, 1: voxel spans (rcAddSpan), 2: voxel triangles
	Partition part;
	int tileSize;        // 0 = solo
	float cs, ch;
	float agentHeight, agentRadius, agentClimb, agentSlope;
	float regionMinSize, regionMergeSize, edgeMaxLen, edgeMaxError;
	int vertsPerPoly;
	float detailSampleDist, detailSampleMaxError;
};

struct TileResult
{
	int tx, ty;
	unsigned char* data;
	int dataSize;
};

static rcContext ctx(false);

static void computeConfig(const Scenario& s, rcConfig& cfg)
{
	memset(&cfg, 0, sizeof(cfg));
	cfg.cs = s.cs;
	cfg.ch = s.ch;
	cfg.walkableSlopeAngle = s.agentSlope;
	cfg.walkableHeight = (int)ceilf(s.agentHeight / cfg.ch);
	cfg.walkableClimb = (int)floorf(s.agentClimb / cfg.ch);
	cfg.walkableRadius = (int)ceilf(s.agentRadius / cfg.cs);
	cfg.maxEdgeLen = (int)(s.edgeMaxLen / s.cs);
	cfg.maxSimplificationError = s.edgeMaxError;
	cfg.minRegionArea = (int)rcSqr(s.regionMinSize);
	cfg.mergeRegionArea = (int)rcSqr(s.regionMergeSize);
	cfg.maxVertsPerPoly = s.vertsPerPoly;
	cfg.detailSampleDist = s.detailSampleDist < 0.9f ? 0 : s.cs * s.detailSampleDist;
	cfg.detailSampleMaxError = s.ch * s.detailSampleMaxError;
}

static void dumpConfig(const rcConfig& cfg)
{
	fprintf(out, "{\"cs\":"); jf(cfg.cs);
	fprintf(out, ",\"ch\":"); jf(cfg.ch);
	fprintf(out, ",\"walkableSlopeAngle\":"); jf(cfg.walkableSlopeAngle);
	fprintf(out, ",\"walkableHeight\":%d,\"walkableClimb\":%d,\"walkableRadius\":%d", cfg.walkableHeight, cfg.walkableClimb, cfg.walkableRadius);
	fprintf(out, ",\"maxEdgeLen\":%d,\"maxSimplificationError\":", cfg.maxEdgeLen); jf(cfg.maxSimplificationError);
	fprintf(out, ",\"minRegionArea\":%d,\"mergeRegionArea\":%d,\"maxVertsPerPoly\":%d", cfg.minRegionArea, cfg.mergeRegionArea, cfg.maxVertsPerPoly);
	fprintf(out, ",\"detailSampleDist\":"); jf(cfg.detailSampleDist);
	fprintf(out, ",\"detailSampleMaxError\":"); jf(cfg.detailSampleMaxError);
	fprintf(out, ",\"tileSize\":%d,\"borderSize\":%d}", cfg.tileSize, cfg.borderSize);
}

// World space center of a poly mesh polygon (from its quantized verts).
static void polyCenterWorld(const rcPolyMesh* pm, int p, float* c)
{
	const unsigned short* poly = &pm->polys[p * 2 * pm->nvp];
	c[0] = c[1] = c[2] = 0;
	int nv = 0;
	for (int j = 0; j < pm->nvp; ++j)
	{
		if (poly[j] == RC_MESH_NULL_IDX) break;
		const unsigned short* v = &pm->verts[poly[j] * 3];
		c[0] += pm->bmin[0] + v[0] * pm->cs;
		c[1] += pm->bmin[1] + v[1] * pm->ch;
		c[2] += pm->bmin[2] + v[2] * pm->cs;
		nv++;
	}
	const float sc = 1.0f / nv;
	c[0] *= sc;
	c[1] *= sc;
	c[2] *= sc;
}

// Builds one tile (or the whole mesh when tileSize == 0). Writes the tile
// JSON object and returns the Detour tile data.
static bool buildTile(const Scenario& s, const Mesh& mesh, const Voxels& vox, const rcConfig& base,
                      const float* bmin, const float* bmax, int tx, int ty, TileResult& res)
{
	rcConfig cfg = base;
	rcVcopy(cfg.bmin, bmin);
	rcVcopy(cfg.bmax, bmax);
	if (s.tileSize > 0)
	{
		cfg.bmin[0] -= cfg.borderSize * cfg.cs;
		cfg.bmin[2] -= cfg.borderSize * cfg.cs;
		cfg.bmax[0] += cfg.borderSize * cfg.cs;
		cfg.bmax[2] += cfg.borderSize * cfg.cs;
	}
	else
	{
		rcCalcGridSize(cfg.bmin, cfg.bmax, cfg.cs, &cfg.width, &cfg.height);
	}

	rcHeightfield* hf = rcAllocHeightfield();
	rcCreateHeightfield(&ctx, *hf, cfg.width, cfg.height, cfg.bmin, cfg.bmax, cfg.cs, cfg.ch);
	if (s.kind != 1)
	{
		const int ntris = (int)mesh.tris.size() / 3;
		std::vector<unsigned char> areas(ntris, 0);
		rcMarkWalkableTriangles(&ctx, cfg.walkableSlopeAngle, &mesh.verts[0], (int)mesh.verts.size() / 3,
		                        &mesh.tris[0], ntris, &areas[0]);
		rcRasterizeTriangles(&ctx, &mesh.verts[0], (int)mesh.verts.size() / 3, &mesh.tris[0], &areas[0], ntris,
		                     *hf, cfg.walkableClimb);
	}
	else
	{
		// Voxel columns. Voxel origin is (0,0,0); hf.bmin may be shifted by
		// whole cells (tiles). Voxel size == cs, voxel height == k * ch.
		const int k = (int)(vox.height / cfg.ch + 0.5f);
		const int ox = (int)floorf((cfg.bmin[0] - 0.0f) / cfg.cs + 0.5f);
		const int oz = (int)floorf((cfg.bmin[2] - 0.0f) / cfg.cs + 0.5f);
		for (size_t i = 0; i < vox.spans.size(); ++i)
		{
			const VoxelSpan& v = vox.spans[i];
			const int x = v.x - ox;
			const int z = v.z - oz;
			if (x < 0 || z < 0 || x >= cfg.width || z >= cfg.height) continue;
			rcAddSpan(&ctx, *hf, x, z, (unsigned short)(v.y0 * k), (unsigned short)(v.y1 * k), RC_WALKABLE_AREA, cfg.walkableClimb);
		}
	}
	const int rawSpans = rcGetHeightFieldSpanCount(&ctx, *hf);
	rcFilterLowHangingWalkableObstacles(&ctx, cfg.walkableClimb, *hf);
	rcFilterLedgeSpans(&ctx, cfg.walkableHeight, cfg.walkableClimb, *hf);
	rcFilterWalkableLowHeightSpans(&ctx, cfg.walkableHeight, *hf);
	const int filteredSpans = rcGetHeightFieldSpanCount(&ctx, *hf);

	rcCompactHeightfield* chf = rcAllocCompactHeightfield();
	rcBuildCompactHeightfield(&ctx, cfg.walkableHeight, cfg.walkableClimb, *hf, *chf);
	rcFreeHeightField(hf);
	rcErodeWalkableArea(&ctx, cfg.walkableRadius, *chf);
	int walkableAfterErode = 0;
	for (int i = 0; i < chf->spanCount; ++i) if (chf->areas[i] != RC_NULL_AREA) walkableAfterErode++;

	if (s.part == PART_WATERSHED)
	{
		rcBuildDistanceField(&ctx, *chf);
		rcBuildRegions(&ctx, *chf, cfg.borderSize, cfg.minRegionArea, cfg.mergeRegionArea);
	}
	else if (s.part == PART_MONOTONE)
	{
		rcBuildRegionsMonotone(&ctx, *chf, cfg.borderSize, cfg.minRegionArea, cfg.mergeRegionArea);
	}
	else
	{
		rcBuildLayerRegions(&ctx, *chf, cfg.borderSize, cfg.minRegionArea);
	}
	// checksum of the region ids and distance field.
	unsigned int regHash = 2166136261u, distHash = 2166136261u;
	for (int i = 0; i < chf->spanCount; ++i)
	{
		regHash = (regHash ^ chf->spans[i].reg) * 16777619u;
		if (chf->dist) distHash = (distHash ^ chf->dist[i]) * 16777619u;
	}

	rcContourSet* cset = rcAllocContourSet();
	rcBuildContours(&ctx, *chf, cfg.maxSimplificationError, cfg.maxEdgeLen, *cset);
	int contVerts = 0, contRVerts = 0;
	unsigned int contHash = 2166136261u;
	for (int i = 0; i < cset->nconts; ++i)
	{
		contVerts += cset->conts[i].nverts;
		contRVerts += cset->conts[i].nrverts;
		for (int j = 0; j < cset->conts[i].nverts * 4; ++j)
			contHash = (contHash ^ (unsigned int)cset->conts[i].verts[j]) * 16777619u;
	}

	rcPolyMesh* pmesh = rcAllocPolyMesh();
	rcBuildPolyMesh(&ctx, *cset, cfg.maxVertsPerPoly, *pmesh);
	rcPolyMeshDetail* dmesh = rcAllocPolyMeshDetail();
	rcBuildPolyMeshDetail(&ctx, *pmesh, *chf, cfg.detailSampleDist, cfg.detailSampleMaxError, *dmesh);

	fprintf(out, "{\"tx\":%d,\"ty\":%d,\"width\":%d,\"height\":%d", tx, ty, cfg.width, cfg.height);
	fprintf(out, ",\"bmin\":"); jFloatArr(cfg.bmin, 3);
	fprintf(out, ",\"bmax\":"); jFloatArr(cfg.bmax, 3);
	fprintf(out, ",\"rawSpans\":%d,\"filteredSpans\":%d,\"chfSpans\":%d,\"walkableAfterErode\":%d",
	        rawSpans, filteredSpans, chf->spanCount, walkableAfterErode);
	fprintf(out, ",\"maxDistance\":%d,\"maxRegions\":%d,\"regHash\":%u,\"distHash\":%u",
	        chf->maxDistance, chf->maxRegions, regHash, distHash);
	fprintf(out, ",\"nconts\":%d,\"contVerts\":%d,\"contRVerts\":%d,\"contHash\":%u", cset->nconts, contVerts, contRVerts, contHash);
	fprintf(out, ",\"pmesh\":{\"nverts\":%d,\"npolys\":%d,\"nvp\":%d,\"verts\":", pmesh->nverts, pmesh->npolys, pmesh->nvp);
	jIntArr(pmesh->verts, pmesh->nverts * 3);
	fprintf(out, ",\"polys\":"); jIntArr(pmesh->polys, pmesh->npolys * pmesh->nvp * 2);
	fprintf(out, ",\"regs\":"); jIntArr(pmesh->regs, pmesh->npolys);
	fprintf(out, ",\"areas\":"); jIntArr(pmesh->areas, pmesh->npolys);
	fprintf(out, "},\"dmesh\":{\"nmeshes\":%d,\"nverts\":%d,\"ntris\":%d,\"meshes\":", dmesh->nmeshes, dmesh->nverts, dmesh->ntris);
	jUintArr(dmesh->meshes, dmesh->nmeshes * 4);
	fprintf(out, ",\"tris\":"); jIntArr(dmesh->tris, dmesh->ntris * 4);
	fprintf(out, ",\"verts\":"); jFloatArr(dmesh->verts, dmesh->nverts * 3);
	fprintf(out, "}");

	res.tx = tx;
	res.ty = ty;
	res.data = 0;
	res.dataSize = 0;
	if (pmesh->npolys > 0 && pmesh->nverts > 0)
	{
		for (int i = 0; i < pmesh->npolys; ++i)
			if (pmesh->areas[i] == RC_WALKABLE_AREA) pmesh->flags[i] = 1;

		dtNavMeshCreateParams params;
		memset(&params, 0, sizeof(params));
		params.verts = pmesh->verts;
		params.vertCount = pmesh->nverts;
		params.polys = pmesh->polys;
		params.polyAreas = pmesh->areas;
		params.polyFlags = pmesh->flags;
		params.polyCount = pmesh->npolys;
		params.nvp = pmesh->nvp;
		params.detailMeshes = dmesh->meshes;
		params.detailVerts = dmesh->verts;
		params.detailVertsCount = dmesh->nverts;
		params.detailTris = dmesh->tris;
		params.detailTriCount = dmesh->ntris;
		// Two off-mesh connections per tile between poly centers: one
		// bidirectional inside the tile, one one-way whose end is moved a
		// tile width along x in tiled scenarios.
		float omVerts[12];
		float omRad[2] = { s.agentRadius, s.agentRadius };
		unsigned short omFlags[2] = { 1, 1 };
		unsigned char omAreas[2] = { RC_WALKABLE_AREA, RC_WALKABLE_AREA };
		unsigned char omDir[2] = { 1, 0 };
		unsigned int omUser[2] = { 1000u + (unsigned)tx, 2000u + (unsigned)ty };
		int omCount = 0;
		if (pmesh->npolys >= 4)
		{
			const int np = pmesh->npolys;
			polyCenterWorld(pmesh, 0, &omVerts[0]);
			polyCenterWorld(pmesh, np / 2, &omVerts[3]);
			polyCenterWorld(pmesh, np / 3, &omVerts[6]);
			polyCenterWorld(pmesh, 2 * np / 3, &omVerts[9]);
			if (s.tileSize > 0) omVerts[9] += s.tileSize * s.cs;
			omCount = 2;
		}
		params.offMeshConVerts = omVerts;
		params.offMeshConRad = omRad;
		params.offMeshConFlags = omFlags;
		params.offMeshConAreas = omAreas;
		params.offMeshConDir = omDir;
		params.offMeshConUserID = omUser;
		params.offMeshConCount = omCount;
		params.walkableHeight = s.agentHeight;
		params.walkableRadius = s.agentRadius;
		params.walkableClimb = s.agentClimb;
		params.tileX = tx;
		params.tileY = ty;
		params.tileLayer = 0;
		rcVcopy(params.bmin, pmesh->bmin);
		rcVcopy(params.bmax, pmesh->bmax);
		params.cs = cfg.cs;
		params.ch = cfg.ch;
		params.buildBvTree = true;
		if (!dtCreateNavMeshData(&params, &res.data, &res.dataSize))
		{
			res.data = 0;
			res.dataSize = 0;
		}
	}
	fprintf(out, ",\"navDataSize\":%d}", res.dataSize);

	rcFreeCompactHeightfield(chf);
	rcFreeContourSet(cset);
	rcFreePolyMesh(pmesh);
	rcFreePolyMeshDetail(dmesh);
	return true;
}

// ---------------------------------------------------------------- queries

struct QueryPair { float a[3], b[3]; };

// Deterministic random numbers for findRandomPoint (same LCG in the Go test).
static unsigned int randState = 1;
static float lcgRand()
{
	randState = randState * 1664525u + 1013904223u;
	return (float)(randState >> 8) * (1.0f / 16777216.0f);
}

static void extraQueries(dtNavMeshQuery* q, const dtQueryFilter& filter, const float* ext, const QueryPair& p, int k,
                         dtPolyRef sref, dtPolyRef eref, const float* spos, const float* epos)
{
	const int MAX = 256;
	const int MAXR = 64;
	dtPolyRef refs[MAXR], parents[MAXR];
	float costs[MAXR];
	int n = 0;

	// Dijkstra around a circle, then the path back to the last result.
	dtStatus st = DT_FAILURE;
	if (sref) st = q->findPolysAroundCircle(sref, spos, 3.0f, &filter, refs, parents, costs, &n, MAXR);
	fprintf(out, ",\"circleStatus\":%u,\"circleRefs\":", st); jUintArr(refs, n);
	fprintf(out, ",\"circleParents\":"); jUintArr(parents, n);
	fprintf(out, ",\"circleCosts\":"); jFloatArr(costs, n);
	dtPolyRef dpath[MAX];
	int ndpath = 0;
	st = DT_FAILURE;
	if (n > 0) st = q->getPathFromDijkstraSearch(refs[n - 1], dpath, &ndpath, MAX);
	fprintf(out, ",\"dijkstraStatus\":%u,\"dijkstraPath\":", st); jUintArr(dpath, ndpath);

	// Dijkstra inside a square.
	n = 0;
	st = DT_FAILURE;
	if (sref)
	{
		const float shape[12] = {
			spos[0] - 1.5f, spos[1], spos[2] - 1.5f,
			spos[0] - 1.5f, spos[1], spos[2] + 1.5f,
			spos[0] + 1.5f, spos[1], spos[2] + 1.5f,
			spos[0] + 1.5f, spos[1], spos[2] - 1.5f,
		};
		st = q->findPolysAroundShape(sref, shape, 4, &filter, refs, parents, costs, &n, MAXR);
	}
	fprintf(out, ",\"shapeStatus\":%u,\"shapeRefs\":", st); jUintArr(refs, n);
	fprintf(out, ",\"shapeCosts\":"); jFloatArr(costs, n);

	// Local neighbourhood.
	n = 0;
	st = DT_FAILURE;
	if (sref) st = q->findLocalNeighbourhood(sref, spos, 2.0f, &filter, refs, parents, &n, 32);
	fprintf(out, ",\"localStatus\":%u,\"localRefs\":", st); jUintArr(refs, n);
	fprintf(out, ",\"localParents\":"); jUintArr(parents, n);

	// Wall segments with portals.
	float segs[32 * 6];
	dtPolyRef segRefs[32];
	n = 0;
	st = DT_FAILURE;
	if (sref) st = q->getPolyWallSegments(sref, &filter, segs, segRefs, &n, 32);
	fprintf(out, ",\"segStatus\":%u,\"segVerts\":", st); jFloatArr(segs, n * 6);
	fprintf(out, ",\"segRefs\":"); jUintArr(segRefs, n);

	// Polys in the query box around a.
	n = 0;
	st = q->queryPolygons(p.a, ext, &filter, refs, &n, MAXR);
	fprintf(out, ",\"qpStatus\":%u,\"qpRefs\":", st); jUintArr(refs, n);

	// Closest points to b on the start poly.
	float cp[3] = {0, 0, 0}, cpb[3] = {0, 0, 0};
	bool over = false;
	dtStatus cs1 = DT_FAILURE, cs2 = DT_FAILURE;
	if (sref)
	{
		cs1 = q->closestPointOnPoly(sref, p.b, cp, &over);
		cs2 = q->closestPointOnPolyBoundary(sref, p.b, cpb);
	}
	fprintf(out, ",\"cppStatus\":%u,\"cppOver\":%d,\"cppPos\":", cs1, over ? 1 : 0); jFloatArr(cp, 3);
	fprintf(out, ",\"cpbStatus\":%u,\"cpbPos\":", cs2); jFloatArr(cpb, 3);

	// Sliced path finding, plain and any-angle.
	for (int pass = 0; pass < 2; ++pass)
	{
		dtPolyRef spath[MAX];
		int nspath = 0;
		int iters = 0;
		st = q->initSlicedFindPath(sref, eref, spos, epos, &filter, pass ? DT_FINDPATH_ANY_ANGLE : 0);
		while (dtStatusInProgress(st))
		{
			int done = 0;
			st = q->updateSlicedFindPath(16, &done);
			iters += done;
		}
		dtStatus fs = q->finalizeSlicedFindPath(spath, &nspath, MAX);
		fprintf(out, pass ? ",\"slicedAnyStatus\":%u,\"slicedAnyIters\":%d,\"slicedAnyPath\":" : ",\"slicedStatus\":%u,\"slicedIters\":%d,\"slicedPath\":", fs, iters);
		jUintArr(spath, nspath);
	}

	// Raycast with costs.
	dtRaycastHit hit;
	memset(&hit, 0, sizeof(hit));
	dtPolyRef hpath[MAX];
	hit.path = hpath;
	hit.maxPath = MAX;
	st = DT_FAILURE;
	if (sref) st = q->raycast(sref, spos, epos, &filter, DT_RAYCAST_USE_COSTS, &hit, 0);
	fprintf(out, ",\"rayCostStatus\":%u,\"rayCostT\":", st); jf(hit.t);
	fprintf(out, ",\"rayCost\":"); jf(hit.pathCost);
	fprintf(out, ",\"rayCostEdge\":%d", st == DT_FAILURE ? 0 : hit.hitEdgeIndex);

	// Random points.
	randState = (unsigned)k + 1;
	dtPolyRef rref = 0;
	float rpt[3] = {0, 0, 0};
	st = q->findRandomPoint(&filter, lcgRand, &rref, rpt);
	fprintf(out, ",\"randStatus\":%u,\"randRef\":%u,\"randPos\":", st, rref); jFloatArr(rpt, 3);
	rref = 0;
	rpt[0] = rpt[1] = rpt[2] = 0;
	st = DT_FAILURE;
	if (sref) st = q->findRandomPointAroundCircle(sref, spos, 3.0f, &filter, lcgRand, &rref, rpt);
	fprintf(out, ",\"randCStatus\":%u,\"randCRef\":%u,\"randCPos\":", st, rref); jFloatArr(rpt, 3);
}

static void runQueries(dtNavMeshQuery* q, const std::vector<QueryPair>& pairs)
{
	dtQueryFilter filter;
	const float ext[3] = { 2.0f, 4.0f, 2.0f };
	const int MAX = 256;
	fputc('[', out);
	for (size_t k = 0; k < pairs.size(); ++k)
	{
		const QueryPair& p = pairs[k];
		if (k) fputc(',', out);
		dtPolyRef sref = 0, eref = 0;
		float spos[3] = {0, 0, 0}, epos[3] = {0, 0, 0};
		dtStatus s1 = q->findNearestPoly(p.a, ext, &filter, &sref, spos);
		dtStatus s2 = q->findNearestPoly(p.b, ext, &filter, &eref, epos);
		fprintf(out, "{\"a\":"); jFloatArr(p.a, 3);
		fprintf(out, ",\"b\":"); jFloatArr(p.b, 3);
		fprintf(out, ",\"nearestStatus\":[%u,%u],\"startRef\":%u,\"endRef\":%u,\"startPos\":", s1, s2, sref, eref);
		jFloatArr(spos, 3);
		fprintf(out, ",\"endPos\":"); jFloatArr(epos, 3);

		dtPolyRef path[MAX];
		int npath = 0;
		dtStatus ps = q->findPath(sref, eref, spos, epos, &filter, path, &npath, MAX);
		fprintf(out, ",\"pathStatus\":%u,\"path\":", ps);
		jUintArr(path, npath);

		float straight[MAX * 3];
		unsigned char sflags[MAX];
		dtPolyRef srefs[MAX];
		int nstraight = 0;
		dtStatus ss = DT_FAILURE;
		if (npath > 0)
			ss = q->findStraightPath(spos, epos, path, npath, straight, sflags, srefs, &nstraight, MAX, 0);
		fprintf(out, ",\"straightStatus\":%u,\"straight\":", ss);
		jFloatArr(straight, nstraight * 3);
		fprintf(out, ",\"straightFlags\":"); jIntArr(sflags, nstraight);
		fprintf(out, ",\"straightRefs\":"); jUintArr(srefs, nstraight);

		// Straight path with area/all crossings.
		nstraight = 0;
		ss = DT_FAILURE;
		if (npath > 0)
			ss = q->findStraightPath(spos, epos, path, npath, straight, sflags, srefs, &nstraight, MAX, DT_STRAIGHTPATH_ALL_CROSSINGS);
		fprintf(out, ",\"straightAllStatus\":%u,\"straightAll\":", ss);
		jFloatArr(straight, nstraight * 3);

		// Raycast.
		float t = 0, hitNormal[3] = {0, 0, 0};
		dtPolyRef rpath[MAX];
		int nrpath = 0;
		dtStatus rs = DT_FAILURE;
		if (sref)
			rs = q->raycast(sref, spos, epos, &filter, &t, hitNormal, rpath, &nrpath, MAX);
		fprintf(out, ",\"rayStatus\":%u,\"rayT\":", rs);
		jf(t);
		fprintf(out, ",\"rayNormal\":"); jFloatArr(hitNormal, 3);
		fprintf(out, ",\"rayPath\":"); jUintArr(rpath, nrpath);

		// Move along surface.
		float mpos[3] = {0, 0, 0};
		dtPolyRef visited[16];
		int nvisited = 0;
		dtStatus ms = DT_FAILURE;
		if (sref)
			ms = q->moveAlongSurface(sref, spos, epos, &filter, mpos, visited, &nvisited, 16);
		fprintf(out, ",\"moveStatus\":%u,\"movePos\":", ms);
		jFloatArr(mpos, 3);
		fprintf(out, ",\"moveVisited\":"); jUintArr(visited, nvisited);

		// Poly height at the query point a.
		float h = 0;
		dtStatus hs = DT_FAILURE;
		if (sref)
			hs = q->getPolyHeight(sref, p.a, &h);
		fprintf(out, ",\"heightStatus\":%u,\"height\":", hs);
		jf(h);

		// Distance to wall.
		float hitDist = 0, hitPos[3] = {0, 0, 0}, wallNormal[3] = {0, 0, 0};
		dtStatus ws = DT_FAILURE;
		if (sref)
			ws = q->findDistanceToWall(sref, spos, 5.0f, &filter, &hitDist, hitPos, wallNormal);
		fprintf(out, ",\"wallStatus\":%u,\"wallDist\":", ws);
		jf(hitDist);
		fprintf(out, ",\"wallPos\":"); jFloatArr(hitPos, 3);
		fprintf(out, ",\"wallNormal\":"); jFloatArr(wallNormal, 3);
		extraQueries(q, filter, ext, p, (int)k, sref, eref, spos, epos);
		fprintf(out, "}");
	}
	fputc(']', out);
}

// Picks query points from poly centers of the built tiles.
static void pickPairs(const dtNavMesh* nav, int count, std::vector<QueryPair>& pairs)
{
	std::vector<float> pts;
	for (int i = 0; i < nav->getMaxTiles(); ++i)
	{
		const dtMeshTile* tile = nav->getTile(i);
		if (!tile || !tile->header) continue;
		for (int j = 0; j < tile->header->polyCount; ++j)
		{
			const dtPoly* poly = &tile->polys[j];
			float c[3] = {0, 0, 0};
			for (int v = 0; v < poly->vertCount; ++v)
				dtVadd(c, c, &tile->verts[poly->verts[v] * 3]);
			dtVscale(c, c, 1.0f / poly->vertCount);
			pts.push_back(c[0]);
			pts.push_back(c[1] + 0.5f);
			pts.push_back(c[2]);
		}
	}
	const int n = (int)pts.size() / 3;
	if (n == 0) return;
	for (int k = 0; k < count; ++k)
	{
		QueryPair p;
		const int a = (int)(((unsigned)k * 7919u + 1u) % (unsigned)n);
		const int b = (int)(((unsigned)k * 104729u + 7u) % (unsigned)n);
		rcVcopy(p.a, &pts[a * 3]);
		rcVcopy(p.b, &pts[b * 3]);
		pairs.push_back(p);
	}
}

// ---------------------------------------------------------------- bench

static bool benchMode = false;

static double nowSec()
{
	using namespace std::chrono;
	return duration<double>(steady_clock::now().time_since_epoch()).count();
}

// Times the same operations as the Go benchmarks (BenchmarkBuild*, BenchmarkFindPath*).
static void runBench(const Scenario& s, const Mesh& mesh, const Voxels& vox, const rcConfig& cfg,
                     const float* bmin, const float* bmax, dtNavMeshQuery* q, const std::vector<QueryPair>& pairs)
{
	FILE* saved = out;
	out = fopen("/dev/null", "wb");
	int tx = 0, ty = 0;
	float tbmin[3], tbmax[3];
	rcVcopy(tbmin, bmin);
	rcVcopy(tbmax, bmax);
	if (s.tileSize > 0)
	{
		tx = ty = (s.tileSize == 48) ? 3 : 1;
		const float tcs = cfg.tileSize * cfg.cs;
		tbmin[0] = bmin[0] + tx * tcs;
		tbmin[2] = bmin[2] + ty * tcs;
		tbmax[0] = bmin[0] + (tx + 1) * tcs;
		tbmax[2] = bmin[2] + (ty + 1) * tcs;
	}
	int n = 0;
	double t0 = nowSec(), t1 = t0;
	while (t1 - t0 < 2.0)
	{
		TileResult r;
		buildTile(s, mesh, vox, cfg, tbmin, tbmax, tx, ty, r);
		dtFree(r.data);
		n++;
		t1 = nowSec();
	}
	const double buildUs = (t1 - t0) / n * 1e6;

	dtQueryFilter filter;
	const float ext[3] = { 2.0f, 4.0f, 2.0f };
	std::vector<dtPolyRef> refs;
	std::vector<float> pos;
	for (size_t k = 0; k < pairs.size(); ++k)
	{
		dtPolyRef a = 0, b = 0;
		float pa[3], pb[3];
		q->findNearestPoly(pairs[k].a, ext, &filter, &a, pa);
		q->findNearestPoly(pairs[k].b, ext, &filter, &b, pb);
		if (!a || !b) continue;
		refs.push_back(a); refs.push_back(b);
		pos.insert(pos.end(), pa, pa + 3);
		pos.insert(pos.end(), pb, pb + 3);
	}
	const int np = (int)refs.size() / 2;
	dtPolyRef path[256];
	int npath = 0;
	n = 0;
	t0 = nowSec();
	t1 = t0;
	while (t1 - t0 < 2.0)
	{
		for (int i = 0; i < 1000; ++i, ++n)
		{
			const int k = n % np;
			q->findPath(refs[k * 2], refs[k * 2 + 1], &pos[k * 6], &pos[k * 6 + 3], &filter, path, &npath, 256);
		}
		t1 = nowSec();
	}
	const double pathNs = (t1 - t0) / n * 1e9;
	fclose(out);
	out = saved;
	fprintf(stderr, "bench %s: build tile %d,%d %.0f us, findPath %.0f ns\n", s.name, tx, ty, buildUs, pathNs);
}

// ---------------------------------------------------------------- crowd

// Pristine copies of the tile data of the current scenario, in add order,
// so every crowd run starts from a freshly built navmesh.
static std::vector<TileResult> pristineTiles;

static void keepPristine(const TileResult& r)
{
	TileResult c = r;
	c.data = (unsigned char*)dtAlloc(r.dataSize, DT_ALLOC_PERM);
	memcpy(c.data, r.data, r.dataSize);
	pristineTiles.push_back(c);
}

static void freePristine()
{
	for (size_t i = 0; i < pristineTiles.size(); ++i) dtFree(pristineTiles[i].data);
	pristineTiles.clear();
}

// The tile data of a tiled clone is owned by blobs (removeTile hands it back
// for re-adding); free it after the navmesh.
static dtNavMesh* cloneNav(const Scenario& s, const dtNavMeshParams* params, std::vector<unsigned char*>& blobs)
{
	dtNavMesh* nav = dtAllocNavMesh();
	for (size_t i = 0; i < pristineTiles.size(); ++i)
	{
		unsigned char* d = (unsigned char*)dtAlloc(pristineTiles[i].dataSize, DT_ALLOC_PERM);
		memcpy(d, pristineTiles[i].data, pristineTiles[i].dataSize);
		if (s.tileSize == 0)
			nav->init(d, pristineTiles[i].dataSize, DT_TILE_FREE_DATA);
		else
		{
			if (i == 0) nav->init(params);
			nav->addTile(d, pristineTiles[i].dataSize, 0, 0, 0);
			blobs.push_back(d);
		}
	}
	return nav;
}

static void freeClone(dtNavMesh* nav, std::vector<unsigned char*>& blobs)
{
	dtFreeNavMesh(nav);
	for (size_t i = 0; i < blobs.size(); ++i) dtFree(blobs[i]);
	blobs.clear();
}

// Centers of the ground polys, in tile and poly order (same as the Go test).
static void groundPolyCenters(const dtNavMesh* nav, std::vector<float>& pts)
{
	for (int i = 0; i < nav->getMaxTiles(); ++i)
	{
		const dtMeshTile* tile = nav->getTile(i);
		if (!tile || !tile->header) continue;
		for (int j = 0; j < tile->header->polyCount; ++j)
		{
			const dtPoly* poly = &tile->polys[j];
			if (poly->getType() != DT_POLYTYPE_GROUND) continue;
			float c[3] = {0, 0, 0};
			for (int v = 0; v < poly->vertCount; ++v)
				dtVadd(c, c, &tile->verts[poly->verts[v] * 3]);
			dtVscale(c, c, 1.0f / poly->vertCount);
			pts.insert(pts.end(), c, c + 3);
		}
	}
}

static void sAppendf(std::string& s, const char* fmt, ...) __attribute__((format(printf, 2, 3)));
static void sAppendf(std::string& s, const char* fmt, ...)
{
	char buf[1024];
	va_list ap;
	va_start(ap, fmt);
	vsnprintf(buf, sizeof(buf), fmt, ap);
	va_end(ap);
	s += buf;
}

static void sFloat(std::string& s, float v)
{
	if (v != v) { s += "null"; return; }
	sAppendf(s, "%.9g", v);
}

static void sVec(std::string& s, const float* v, int n)
{
	s += '[';
	for (int i = 0; i < n; ++i) { if (i) s += ','; sFloat(s, v[i]); }
	s += ']';
}

static void sParams(std::string& s, const dtCrowdAgentParams& p)
{
	s += "{\"radius\":"; sFloat(s, p.radius);
	s += ",\"height\":"; sFloat(s, p.height);
	s += ",\"maxAcceleration\":"; sFloat(s, p.maxAcceleration);
	s += ",\"maxSpeed\":"; sFloat(s, p.maxSpeed);
	s += ",\"collisionQueryRange\":"; sFloat(s, p.collisionQueryRange);
	s += ",\"pathOptimizationRange\":"; sFloat(s, p.pathOptimizationRange);
	s += ",\"separationWeight\":"; sFloat(s, p.separationWeight);
	sAppendf(s, ",\"updateFlags\":%d,\"obstacleAvoidanceType\":%d,\"queryFilterType\":%d}",
	         p.updateFlags, p.obstacleAvoidanceType, p.queryFilterType);
}

static void sAvoidParams(std::string& s, const dtObstacleAvoidanceParams& p)
{
	s += "{\"velBias\":"; sFloat(s, p.velBias);
	s += ",\"weightDesVel\":"; sFloat(s, p.weightDesVel);
	s += ",\"weightCurVel\":"; sFloat(s, p.weightCurVel);
	s += ",\"weightSide\":"; sFloat(s, p.weightSide);
	s += ",\"weightToi\":"; sFloat(s, p.weightToi);
	s += ",\"horizTime\":"; sFloat(s, p.horizTime);
	sAppendf(s, ",\"gridSize\":%d,\"adaptiveDivs\":%d,\"adaptiveRings\":%d,\"adaptiveDepth\":%d}",
	         p.gridSize, p.adaptiveDivs, p.adaptiveRings, p.adaptiveDepth);
}

// One crowd run: the crowd, a query for placing targets, the event log
// (replayed by the Go test) and the recorded frames.
struct CrowdRun
{
	const Scenario* scen;
	dtNavMesh* nav;
	dtCrowd* crowd;
	dtNavMeshQuery* q;
	std::vector<float> pts;
	std::string events;
	int tick;
	int removedTx, removedTy;
	unsigned char* removedData;
	int removedSize;
	dtPolyRef saved[4];
	std::vector<unsigned char*> blobs;
};

static const float* pickPoint(const CrowdRun& r, unsigned k)
{
	const unsigned n = (unsigned)r.pts.size() / 3;
	return &r.pts[((k * 7919u + 1u) % n) * 3];
}

static const float* pickTarget(const CrowdRun& r, unsigned k)
{
	const unsigned n = (unsigned)r.pts.size() / 3;
	return &r.pts[((k * 104729u + 7u) % n) * 3];
}

static void evBegin(CrowdRun& r, const char* op)
{
	if (!r.events.empty()) r.events += ',';
	sAppendf(r.events, "{\"tick\":%d,\"op\":\"%s\"", r.tick, op);
}

static int opAdd(CrowdRun& r, const float* pos, const dtCrowdAgentParams& p)
{
	const int idx = r.crowd->addAgent(pos, &p);
	evBegin(r, "add");
	r.events += ",\"pos\":"; sVec(r.events, pos, 3);
	r.events += ",\"params\":"; sParams(r.events, p);
	sAppendf(r.events, ",\"result\":%d}", idx);
	return idx;
}

static void opTargetRef(CrowdRun& r, int agent, dtPolyRef ref, const float* pos)
{
	const bool ok = r.crowd->requestMoveTarget(agent, ref, pos);
	evBegin(r, "target");
	sAppendf(r.events, ",\"agent\":%d,\"ref\":%u,\"pos\":", agent, (unsigned)ref);
	sVec(r.events, pos, 3);
	sAppendf(r.events, ",\"result\":%d}", ok ? 1 : 0);
}

// Places pt on the navmesh like an application would and requests it.
static void opTarget(CrowdRun& r, int agent, const float* pt)
{
	dtPolyRef ref = 0;
	float pos[3];
	dtVcopy(pos, pt);
	r.q->findNearestPoly(pt, r.crowd->getQueryHalfExtents(), r.crowd->getFilter(0), &ref, pos);
	opTargetRef(r, agent, ref, pos);
}

static void opVelocity(CrowdRun& r, int agent, float x, float y, float z)
{
	const float vel[3] = {x, y, z};
	const bool ok = r.crowd->requestMoveVelocity(agent, vel);
	evBegin(r, "velocity");
	sAppendf(r.events, ",\"agent\":%d,\"vel\":", agent);
	sVec(r.events, vel, 3);
	sAppendf(r.events, ",\"result\":%d}", ok ? 1 : 0);
}

static void opReset(CrowdRun& r, int agent)
{
	const bool ok = r.crowd->resetMoveTarget(agent);
	evBegin(r, "reset");
	sAppendf(r.events, ",\"agent\":%d,\"result\":%d}", agent, ok ? 1 : 0);
}

static void opRemove(CrowdRun& r, int agent)
{
	r.crowd->removeAgent(agent);
	evBegin(r, "remove");
	sAppendf(r.events, ",\"agent\":%d}", agent);
}

static void opParams(CrowdRun& r, int agent, const dtCrowdAgentParams& p)
{
	r.crowd->updateAgentParameters(agent, &p);
	evBegin(r, "params");
	sAppendf(r.events, ",\"agent\":%d,\"params\":", agent);
	sParams(r.events, p);
	r.events += '}';
}

static void opPolyFlags(CrowdRun& r, dtPolyRef ref, unsigned short flags)
{
	const dtStatus st = r.nav->setPolyFlags(ref, flags);
	evBegin(r, "polyFlags");
	sAppendf(r.events, ",\"ref\":%u,\"flags\":%d,\"result\":%u}", (unsigned)ref, flags, st);
}

static void opRemoveTile(CrowdRun& r, int tx, int ty)
{
	const dtTileRef ref = r.nav->getTileRefAt(tx, ty, 0);
	r.removedData = 0;
	r.removedSize = 0;
	const dtStatus st = r.nav->removeTile(ref, &r.removedData, &r.removedSize);
	r.removedTx = tx;
	r.removedTy = ty;
	evBegin(r, "removeTile");
	sAppendf(r.events, ",\"tx\":%d,\"ty\":%d,\"result\":%u}", tx, ty, st);
}

static void opAddTile(CrowdRun& r)
{
	dtTileRef ref = 0;
	const dtStatus st = r.nav->addTile(r.removedData, r.removedSize, 0, 0, &ref);
	r.removedData = 0;
	evBegin(r, "addTile");
	sAppendf(r.events, ",\"tx\":%d,\"ty\":%d,\"ref\":%u,\"result\":%u}", r.removedTx, r.removedTy, (unsigned)ref, st);
}

// Finds a ground poly center that cannot be reached from pos (findPath
// gives a partial result that is not caused by a full buffer or node pool).
static bool findUnreachable(CrowdRun& r, const float* pos, float* out)
{
	const dtQueryFilter* filter = r.crowd->getFilter(0);
	const float* ext = r.crowd->getQueryHalfExtents();
	dtPolyRef sref = 0;
	float spos[3];
	r.q->findNearestPoly(pos, ext, filter, &sref, spos);
	if (!sref) return false;
	const unsigned n = (unsigned)r.pts.size() / 3;
	for (unsigned k = 0; k < n; ++k)
	{
		const float* c = &r.pts[((k * 7919u + 13u) % n) * 3];
		dtPolyRef eref = 0;
		float epos[3];
		r.q->findNearestPoly(c, ext, filter, &eref, epos);
		if (!eref) continue;
		dtPolyRef path[256];
		int npath = 0;
		const dtStatus st = r.q->findPath(sref, eref, spos, epos, filter, path, &npath, 256);
		if (dtStatusSucceed(st) && dtStatusDetail(st, DT_PARTIAL_RESULT) &&
		    !dtStatusDetail(st, DT_OUT_OF_NODES) && npath < 256)
		{
			dtVcopy(out, c);
			return true;
		}
	}
	return false;
}

static dtCrowdAgentParams agentParams(float radius, float height, float speed, unsigned char flags, unsigned char oa)
{
	dtCrowdAgentParams p;
	memset(&p, 0, sizeof(p));
	p.radius = radius;
	p.height = height;
	p.maxAcceleration = 8.0f;
	p.maxSpeed = speed;
	p.collisionQueryRange = radius * 12.0f;
	p.pathOptimizationRange = radius * 30.0f;
	p.separationWeight = 2.0f;
	p.updateFlags = flags;
	p.obstacleAvoidanceType = oa;
	p.queryFilterType = 0;
	return p;
}

static const unsigned char ALL_FLAGS = DT_CROWD_ANTICIPATE_TURNS | DT_CROWD_OBSTACLE_AVOIDANCE |
	DT_CROWD_SEPARATION | DT_CROWD_OPTIMIZE_VIS | DT_CROWD_OPTIMIZE_TOPO;

// Many agents crossing (each goes to another one's start), one unreachable
// target, target changes, a velocity request, polys disabled and enabled
// again, agents removed and added, a reset and a parameter change.
static void scriptDungeon(CrowdRun& r)
{
	const int N = 24;
	if (r.tick == 0)
	{
		for (int k = 0; k < N; ++k)
		{
			unsigned char flags = ALL_FLAGS;
			if (k % 6 == 5) flags = DT_CROWD_ANTICIPATE_TURNS | DT_CROWD_OPTIMIZE_VIS | DT_CROWD_OPTIMIZE_TOPO;
			if (k % 7 == 3) flags &= ~DT_CROWD_ANTICIPATE_TURNS;
			const float radius = (k % 5 == 4) ? 0.4f : 0.6f;
			const float speed = (k % 4 == 1) ? 2.5f : 3.5f;
			opAdd(r, pickPoint(r, k), agentParams(radius, 2.0f, speed, flags, (unsigned char)(k % 4)));
		}
		for (int k = 0; k < N; ++k)
		{
			float t[3];
			if (k == 3 && findUnreachable(r, r.crowd->getAgent(k)->npos, t))
				opTarget(r, k, t);
			else
				opTarget(r, k, pickPoint(r, (k + N / 2) % N));
		}
	}
	if (r.tick == 60)
		for (int k = 0; k < N; k += 3) opTarget(r, k, pickTarget(r, k + 100));
	if (r.tick == 90)
		opVelocity(r, 1, 1.5f, 0.0f, 0.5f);
	if (r.tick == 120)
	{
		r.saved[0] = r.crowd->getAgent(4)->targetRef;
		if (r.saved[0]) opPolyFlags(r, r.saved[0], 0);
		const dtPathCorridor& cor = r.crowd->getAgent(5)->corridor;
		r.saved[1] = cor.getPathCount() > 2 ? cor.getPath()[cor.getPathCount() / 2] : 0;
		if (r.saved[1]) opPolyFlags(r, r.saved[1], 0);
	}
	if (r.tick == 150)
	{
		opRemove(r, 6);
		opRemove(r, 7);
	}
	if (r.tick == 170)
	{
		for (int k = 0; k < 3; ++k)
		{
			const int idx = opAdd(r, pickPoint(r, N + k), agentParams(0.6f, 2.0f, 3.5f, ALL_FLAGS, (unsigned char)k));
			if (idx >= 0) opTarget(r, idx, pickTarget(r, N + k));
		}
	}
	if (r.tick == 180)
	{
		if (r.saved[0]) opPolyFlags(r, r.saved[0], 1);
		if (r.saved[1]) opPolyFlags(r, r.saved[1], 1);
	}
	if (r.tick == 200)
	{
		opReset(r, 8);
		opTarget(r, 1, pickPoint(r, 0));
	}
	if (r.tick == 220)
	{
		dtCrowdAgentParams p = r.crowd->getAgent(9)->params;
		p.maxSpeed = 2.0f;
		p.updateFlags = DT_CROWD_ANTICIPATE_TURNS | DT_CROWD_OBSTACLE_AVOIDANCE;
		p.obstacleAvoidanceType = 1;
		opParams(r, 9, p);
	}
}

// Agents crossing a tiled mesh; the middle tile is removed and added back
// while they walk; one unreachable target; retargets; remove/add.
static void scriptNavtestTiles(CrowdRun& r)
{
	const int N = 24;
	if (r.tick == 0)
	{
		for (int k = 0; k < N; ++k)
			opAdd(r, pickPoint(r, k), agentParams(0.6f, 2.0f, 3.5f, ALL_FLAGS, (unsigned char)(k % 4)));
		for (int k = 0; k < N; ++k)
		{
			float t[3];
			if (k == 5 && findUnreachable(r, r.crowd->getAgent(k)->npos, t))
				opTarget(r, k, t);
			else
				opTarget(r, k, pickPoint(r, (k + N / 2) % N));
		}
	}
	if (r.tick == 50)
	{
		const TileResult& t = pristineTiles[pristineTiles.size() / 2];
		opRemoveTile(r, t.tx, t.ty);
	}
	if (r.tick == 110)
		opAddTile(r);
	if (r.tick == 150)
		for (int k = 0; k < N; k += 2) opTarget(r, k, pickTarget(r, k + 50));
	if (r.tick == 200)
	{
		opRemove(r, 3);
		const int idx = opAdd(r, pickPoint(r, 77), agentParams(0.6f, 2.0f, 3.5f, ALL_FLAGS, 2));
		if (idx >= 0) opTarget(r, idx, pickTarget(r, 77));
	}
}

// Smaller agents on the voxel terrain (stairs, plateau, bridge); all
// targets change every 75 ticks; a tile is removed and re-added.
static void scriptVoxel(CrowdRun& r)
{
	const int N = 20;
	if (r.tick == 0)
	{
		for (int k = 0; k < N; ++k)
		{
			const float radius = (k % 3 == 0) ? 0.3f : 0.4f;
			const float height = (k % 2 == 0) ? 1.8f : 1.2f;
			opAdd(r, pickPoint(r, k), agentParams(radius, height, 3.0f, ALL_FLAGS, (unsigned char)(k % 4)));
		}
	}
	if (r.tick % 75 == 0)
		for (int k = 0; k < N; ++k) opTarget(r, k, pickTarget(r, k + r.tick));
	if (r.tick == 200)
	{
		const TileResult& t = pristineTiles[pristineTiles.size() / 3];
		opRemoveTile(r, t.tx, t.ty);
	}
	if (r.tick == 230)
		opAddTile(r);
}

// Two groups of 20 swap places through each other.
static void scriptDense(CrowdRun& r)
{
	const int G = 20;
	if (r.tick != 0) return;
	const dtQueryFilter* filter = r.crowd->getFilter(0);
	const float* ext = r.crowd->getQueryHalfExtents();
	// Pick two group centers 12..40 m apart with a full path between them.
	float ca[3] = {0, 0, 0}, cb[3] = {0, 0, 0};
	for (unsigned k = 0; k < 1000; ++k)
	{
		const float* a = pickPoint(r, k);
		const float* b = pickTarget(r, k);
		const float d = dtVdist2D(a, b);
		if (d < 12.0f || d > 40.0f) continue;
		dtPolyRef sref = 0, eref = 0;
		float spos[3], epos[3];
		r.q->findNearestPoly(a, ext, filter, &sref, spos);
		r.q->findNearestPoly(b, ext, filter, &eref, epos);
		if (!sref || !eref) continue;
		dtPolyRef path[256];
		int npath = 0;
		const dtStatus st = r.q->findPath(sref, eref, spos, epos, filter, path, &npath, 256);
		if (dtStatusFailed(st) || dtStatusDetail(st, DT_PARTIAL_RESULT)) continue;
		dtVcopy(ca, spos);
		dtVcopy(cb, epos);
		break;
	}
	float pa[G][3], pb[G][3];
	for (int k = 0; k < G; ++k)
	{
		const float dx = (float)(k % 5) - 2.0f, dz = (float)(k / 5) - 1.5f;
		pa[k][0] = ca[0] + dx; pa[k][1] = ca[1]; pa[k][2] = ca[2] + dz;
		pb[k][0] = cb[0] + dx; pb[k][1] = cb[1]; pb[k][2] = cb[2] + dz;
	}
	for (int k = 0; k < G; ++k)
		opAdd(r, pa[k], agentParams(0.5f, 2.0f, 3.0f, ALL_FLAGS, 3));
	for (int k = 0; k < G; ++k)
		opAdd(r, pb[k], agentParams(0.5f, 2.0f, 3.0f, ALL_FLAGS, 3));
	for (int k = 0; k < G; ++k)
	{
		opTarget(r, k, pb[G - 1 - k]);
		opTarget(r, G + k, pa[G - 1 - k]);
	}
}

static void recordFrame(CrowdRun& r, std::string& frames)
{
	if (!frames.empty()) frames += ',';
	sAppendf(frames, "{\"vsc\":%d,\"a\":[", r.crowd->getVelocitySampleCount());
	bool first = true;
	for (int i = 0; i < r.crowd->getAgentCount(); ++i)
	{
		const dtCrowdAgent* ag = r.crowd->getAgent(i);
		if (!ag->active) continue;
		if (!first) frames += ',';
		first = false;
		// Integers: index, state, target state, partial, corners, neighbours,
		// corridor length, first and last corridor poly, target ref, then
		// the corner flags, corner polys and neighbour indices.
		sAppendf(frames, "{\"n\":[%d,%d,%d,%d,%d,%d,%d,%u,%u,%u", i, ag->state, ag->targetState, ag->partial ? 1 : 0,
		         ag->ncorners, ag->nneis, ag->corridor.getPathCount(), (unsigned)ag->corridor.getFirstPoly(),
		         (unsigned)ag->corridor.getLastPoly(), (unsigned)ag->targetRef);
		for (int j = 0; j < ag->ncorners; ++j) sAppendf(frames, ",%d", ag->cornerFlags[j]);
		for (int j = 0; j < ag->ncorners; ++j) sAppendf(frames, ",%u", (unsigned)ag->cornerPolys[j]);
		for (int j = 0; j < ag->nneis; ++j) sAppendf(frames, ",%d", ag->neis[j].idx);
		// Floats: desired speed, position, velocity, desired velocity,
		// avoidance velocity, corridor target, corners.
		frames += "],\"f\":[";
		sFloat(frames, ag->desiredSpeed);
		const float* vs[5] = {ag->npos, ag->vel, ag->dvel, ag->nvel, ag->corridor.getTarget()};
		for (int v = 0; v < 5; ++v)
			for (int c = 0; c < 3; ++c) { frames += ','; sFloat(frames, vs[v][c]); }
		for (int j = 0; j < ag->ncorners * 3; ++j) { frames += ','; sFloat(frames, ag->cornerVerts[j]); }
		frames += "]}";
	}
	frames += "]}";
}

struct CrowdScenario
{
	const char* name;
	const char* nav;
	int maxAgents;
	float maxAgentRadius;
	int ticks;
	void (*script)(CrowdRun&);
};

static const CrowdScenario crowdScenarios[] = {
	{"crowd_dungeon", "dungeon_solo_watershed", 32, 0.6f, 300, scriptDungeon},
	{"crowd_navtest_tiles", "navtest_tiled_watershed", 32, 0.6f, 300, scriptNavtestTiles},
	{"crowd_voxel", "voxel_spans_tiled_watershed", 24, 0.4f, 300, scriptVoxel},
	{"crowd_dense", "navtest_solo_watershed", 40, 0.5f, 300, scriptDense},
};

static const float CROWD_DT = 0.05f;

static void setupAvoidance(dtCrowd* crowd)
{
	// Low, medium, good and high quality, as in RecastDemo's crowd tool.
	dtObstacleAvoidanceParams params;
	memcpy(&params, crowd->getObstacleAvoidanceParams(0), sizeof(dtObstacleAvoidanceParams));
	params.velBias = 0.5f;
	params.adaptiveDivs = 5;
	params.adaptiveRings = 2;
	params.adaptiveDepth = 1;
	crowd->setObstacleAvoidanceParams(0, &params);
	params.adaptiveDepth = 2;
	crowd->setObstacleAvoidanceParams(1, &params);
	params.adaptiveDivs = 7;
	params.adaptiveDepth = 3;
	crowd->setObstacleAvoidanceParams(2, &params);
	params.adaptiveRings = 3;
	crowd->setObstacleAvoidanceParams(3, &params);
}

static void runCrowd(const Scenario& s, const dtNavMeshParams* navParams, const CrowdScenario& cs, const char* outDir)
{
	CrowdRun r;
	r.scen = &s;
	r.nav = cloneNav(s, navParams, r.blobs);
	r.crowd = dtAllocCrowd();
	r.crowd->init(cs.maxAgents, cs.maxAgentRadius, r.nav);
	setupAvoidance(r.crowd);
	r.q = dtAllocNavMeshQuery();
	r.q->init(r.nav, 2048);
	groundPolyCenters(r.nav, r.pts);
	r.removedData = 0;
	r.removedSize = 0;
	memset(r.saved, 0, sizeof(r.saved));

	std::string frames;
	for (r.tick = 0; r.tick < cs.ticks; ++r.tick)
	{
		cs.script(r);
		r.crowd->update(CROWD_DT, 0);
		recordFrame(r, frames);
	}

	std::string p = std::string(outDir) + "/" + cs.name + ".json";
	FILE* f = fopen(p.c_str(), "wb");
	if (!f) { fprintf(stderr, "cannot write %s\n", p.c_str()); exit(1); }
	fprintf(f, "{\"name\":\"%s\",\"nav\":\"%s\",\"maxAgents\":%d,\"maxAgentRadius\":", cs.name, cs.nav, cs.maxAgents);
	std::string hdr;
	sFloat(hdr, cs.maxAgentRadius);
	hdr += ",\"dt\":";
	sFloat(hdr, CROWD_DT);
	sAppendf(hdr, ",\"ticks\":%d,\"avoidance\":[", cs.ticks);
	for (int i = 0; i < DT_CROWD_MAX_OBSTAVOIDANCE_PARAMS; ++i)
	{
		if (i) hdr += ',';
		sAvoidParams(hdr, *r.crowd->getObstacleAvoidanceParams(i));
	}
	hdr += "],\"events\":[";
	fputs(hdr.c_str(), f);
	fputs(r.events.c_str(), f);
	fputs("],\"frames\":[\n", f);
	fputs(frames.c_str(), f);
	fputs("]}\n", f);
	fclose(f);
	fprintf(stderr, "wrote %s\n", p.c_str());

	dtFreeNavMeshQuery(r.q);
	dtFreeCrowd(r.crowd);
	freeClone(r.nav, r.blobs);
}

// Obstacle avoidance on random obstacle sets, grid and adaptive sampling,
// with the debug samples of the first cases.
static void runAvoidanceCases(const char* outDir)
{
	std::string s = "{\"cases\":[\n";
	randState = 12345;
	const int gridSizes[4] = {5, 9, 13, 21};
	const int divs[7] = {1, 3, 5, 7, 9, 15, 31};
	dtObstacleAvoidanceQuery* oq = dtAllocObstacleAvoidanceQuery();
	oq->init(6, 8);
	dtObstacleAvoidanceDebugData* dbg = dtAllocObstacleAvoidanceDebugData();
	dbg->init(2048);
	for (int c = 0; c < 64; ++c)
	{
		if (c) s += ",\n";
		float pos[3] = {lcgRand() * 4 - 2, lcgRand(), lcgRand() * 4 - 2};
		const float rad = 0.3f + lcgRand() * 0.4f;
		const float vmax = (c % 9 == 8) ? 0.0f : 1.0f + lcgRand() * 3.0f;
		float vel[3] = {lcgRand() * 4 - 2, 0, lcgRand() * 4 - 2};
		float dvel[3] = {lcgRand() * 4 - 2, 0, lcgRand() * 4 - 2};
		dtObstacleAvoidanceParams p;
		p.velBias = lcgRand() * 0.8f;
		p.weightDesVel = 1.0f + lcgRand() * 2.0f;
		p.weightCurVel = lcgRand();
		p.weightSide = lcgRand();
		p.weightToi = 1.0f + lcgRand() * 3.0f;
		p.horizTime = 1.0f + lcgRand() * 3.0f;
		p.gridSize = (unsigned char)gridSizes[c % 4];
		p.adaptiveDivs = (unsigned char)divs[c % 7];
		p.adaptiveRings = (unsigned char)(1 + c % 4);
		p.adaptiveDepth = (unsigned char)(1 + c % 5);
		oq->reset();
		const int nc = c % 7, ns = (c * 3) % 9;
		s += "{\"pos\":"; sVec(s, pos, 3);
		s += ",\"rad\":"; sFloat(s, rad);
		s += ",\"vmax\":"; sFloat(s, vmax);
		s += ",\"vel\":"; sVec(s, vel, 3);
		s += ",\"dvel\":"; sVec(s, dvel, 3);
		s += ",\"params\":"; sAvoidParams(s, p);
		s += ",\"circles\":[";
		for (int i = 0; i < nc; ++i)
		{
			float cp[3] = {pos[0] + lcgRand() * 6 - 3, pos[1], pos[2] + lcgRand() * 6 - 3};
			if (i == 0 && c % 5 == 0) dtVcopy(cp, pos); // overlapping obstacle
			const float cr = 0.2f + lcgRand() * 0.5f;
			float cv[3] = {lcgRand() * 2 - 1, 0, lcgRand() * 2 - 1};
			float cdv[3] = {lcgRand() * 2 - 1, 0, lcgRand() * 2 - 1};
			oq->addCircle(cp, cr, cv, cdv);
			if (i) s += ',';
			s += "{\"p\":"; sVec(s, cp, 3);
			s += ",\"rad\":"; sFloat(s, cr);
			s += ",\"vel\":"; sVec(s, cv, 3);
			s += ",\"dvel\":"; sVec(s, cdv, 3);
			s += '}';
		}
		s += "],\"segments\":[";
		for (int i = 0; i < ns; ++i)
		{
			float a[3] = {pos[0] + lcgRand() * 8 - 4, pos[1], pos[2] + lcgRand() * 8 - 4};
			float b[3] = {pos[0] + lcgRand() * 8 - 4, pos[1], pos[2] + lcgRand() * 8 - 4};
			if (i == 0 && c % 4 == 1) { a[0] = pos[0] - 1; a[2] = pos[2]; b[0] = pos[0] + 1; b[2] = pos[2]; } // touching
			oq->addSegment(a, b);
			if (i) s += ',';
			s += "{\"p\":"; sVec(s, a, 3);
			s += ",\"q\":"; sVec(s, b, 3);
			s += '}';
		}
		s += ']';
		for (int mode = 0; mode < 2; ++mode)
		{
			float nvel[3];
			dtObstacleAvoidanceDebugData* d = c < 8 ? dbg : 0;
			const int n = mode == 0
				? oq->sampleVelocityGrid(pos, rad, vmax, vel, dvel, nvel, &p, d)
				: oq->sampleVelocityAdaptive(pos, rad, vmax, vel, dvel, nvel, &p, d);
			s += mode == 0 ? ",\"grid\":{\"ns\":" : ",\"adaptive\":{\"ns\":";
			sAppendf(s, "%d,\"nvel\":", n);
			sVec(s, nvel, 3);
			if (d)
			{
				s += ",\"dbg\":[";
				for (int i = 0; i < d->getSampleCount(); ++i)
				{
					if (i) s += ',';
					const float row[7] = {d->getSampleVelocity(i)[0], d->getSampleVelocity(i)[2], d->getSampleSize(i),
					                      d->getSamplePenalty(i), d->getSampleDesiredVelocityPenalty(i),
					                      d->getSampleCurrentVelocityPenalty(i), d->getSampleCollisionTimePenalty(i)};
					sVec(s, row, 7);
				}
				s += ']';
			}
			s += '}';
		}
		s += '}';
	}
	s += "]}\n";
	std::string p = std::string(outDir) + "/crowd_avoidance.json";
	FILE* f = fopen(p.c_str(), "wb");
	if (!f) { fprintf(stderr, "cannot write %s\n", p.c_str()); exit(1); }
	fputs(s.c_str(), f);
	fclose(f);
	fprintf(stderr, "wrote %s\n", p.c_str());
	dtFreeObstacleAvoidanceDebugData(dbg);
	dtFreeObstacleAvoidanceQuery(oq);
}

// Times dtCrowd::update with n agents crossing the mesh (BenchmarkCrowdUpdate
// in nav/crowd): a fresh crowd every 200 ticks, setup not timed.
static void crowdBench(const Scenario& s, const dtNavMeshParams* navParams)
{
	const int counts[3] = {25, 100, 250};
	for (int ci = 0; ci < 3; ++ci)
	{
		const int n = counts[ci];
		double total = 0;
		long ticks = 0;
		while (total < 2.0)
		{
			CrowdRun r;
			r.nav = cloneNav(s, navParams, r.blobs);
			r.crowd = dtAllocCrowd();
			r.crowd->init(n, 0.6f, r.nav);
			r.q = dtAllocNavMeshQuery();
			r.q->init(r.nav, 2048);
			groundPolyCenters(r.nav, r.pts);
			r.tick = 0;
			for (int k = 0; k < n; ++k)
			{
				const dtCrowdAgentParams ap = agentParams(0.6f, 2.0f, 3.5f, ALL_FLAGS, 0);
				r.crowd->addAgent(pickPoint(r, k), &ap);
			}
			for (int k = 0; k < n; ++k)
			{
				dtPolyRef ref = 0;
				float pos[3];
				const float* t = pickTarget(r, k);
				dtVcopy(pos, t);
				r.q->findNearestPoly(t, r.crowd->getQueryHalfExtents(), r.crowd->getFilter(0), &ref, pos);
				r.crowd->requestMoveTarget(k, ref, pos);
			}
			const double t0 = nowSec();
			for (int i = 0; i < 200; ++i)
				r.crowd->update(CROWD_DT, 0);
			total += nowSec() - t0;
			ticks += 200;
			dtFreeNavMeshQuery(r.q);
			dtFreeCrowd(r.crowd);
			freeClone(r.nav, r.blobs);
		}
		fprintf(stderr, "bench %s: crowd update %d agents %.1f us\n", s.name, n, total / ticks * 1e6);
	}
}

// ---------------------------------------------------------------- main

static void runScenario(const Scenario& s, const char* dataDir, const char* outDir)
{
	Mesh mesh;
	Voxels vox;
	std::string path = std::string(dataDir) + "/" + s.input;
	float bmin[3], bmax[3];
	if (s.kind == 0)
	{
		if (!loadObj(path.c_str(), mesh)) { fprintf(stderr, "cannot load %s\n", path.c_str()); exit(1); }
		rcCalcBounds(&mesh.verts[0], (int)mesh.verts.size() / 3, bmin, bmax);
	}
	else if (s.kind == 2)
	{
		if (!loadVoxels(path.c_str(), vox)) { fprintf(stderr, "cannot load %s\n", path.c_str()); exit(1); }
		voxelTriangles(vox, mesh);
		rcCalcBounds(&mesh.verts[0], (int)mesh.verts.size() / 3, bmin, bmax);
	}
	else
	{
		if (!loadVoxels(path.c_str(), vox)) { fprintf(stderr, "cannot load %s\n", path.c_str()); exit(1); }
		int maxY = 0;
		for (size_t i = 0; i < vox.spans.size(); ++i) maxY = vox.spans[i].y1 > maxY ? vox.spans[i].y1 : maxY;
		bmin[0] = 0; bmin[1] = 0; bmin[2] = 0;
		bmax[0] = vox.w * vox.size; bmax[1] = maxY * vox.height; bmax[2] = vox.d * vox.size;
	}

	rcConfig cfg;
	computeConfig(s, cfg);
	if (s.tileSize > 0)
	{
		cfg.tileSize = s.tileSize;
		cfg.borderSize = cfg.walkableRadius + 3;
		cfg.width = cfg.tileSize + cfg.borderSize * 2;
		cfg.height = cfg.tileSize + cfg.borderSize * 2;
	}

	fprintf(out, "{\"name\":\"%s\",\"input\":\"%s\",\"kind\":%d,\"partition\":%d,", s.name, s.input,
	        s.kind, (int)s.part);
	fprintf(out, "\"agent\":["); jf(s.agentHeight); fputc(',', out); jf(s.agentRadius); fputc(',', out); jf(s.agentClimb);
	fprintf(out, "],\"bmin\":"); jFloatArr(bmin, 3);
	fprintf(out, ",\"bmax\":"); jFloatArr(bmax, 3);
	fprintf(out, ",\"config\":"); dumpConfig(cfg);
	fprintf(out, ",\"tiles\":[");

	std::vector<TileResult> tiles;
	freePristine();
	dtNavMesh* nav = dtAllocNavMesh();
	if (s.tileSize == 0)
	{
		TileResult r;
		buildTile(s, mesh, vox, cfg, bmin, bmax, 0, 0, r);
		tiles.push_back(r);
		keepPristine(r);
		nav->init(r.data, r.dataSize, DT_TILE_FREE_DATA);
	}
	else
	{
		int gw = 0, gh = 0;
		rcCalcGridSize(bmin, bmax, cfg.cs, &gw, &gh);
		const int ts = cfg.tileSize;
		const int tw = (gw + ts - 1) / ts;
		const int th = (gh + ts - 1) / ts;
		const float tcs = cfg.tileSize * cfg.cs;

		dtNavMeshParams params;
		rcVcopy(params.orig, bmin);
		params.tileWidth = tcs;
		params.tileHeight = tcs;
		params.maxTiles = 64;
		params.maxPolys = 4096;
		nav->init(&params);

		bool first = true;
		for (int y = 0; y < th; ++y)
		{
			for (int x = 0; x < tw; ++x)
			{
				float tbmin[3], tbmax[3];
				tbmin[0] = bmin[0] + x * tcs;
				tbmin[1] = bmin[1];
				tbmin[2] = bmin[2] + y * tcs;
				tbmax[0] = bmin[0] + (x + 1) * tcs;
				tbmax[1] = bmax[1];
				tbmax[2] = bmin[2] + (y + 1) * tcs;
				if (!first) fputc(',', out);
				first = false;
				TileResult r;
				buildTile(s, mesh, vox, cfg, tbmin, tbmax, x, y, r);
				if (r.data)
				{
					keepPristine(r);
					nav->addTile(r.data, r.dataSize, 0, 0, 0);
					tiles.push_back(r);
				}
			}
		}
	}
	fprintf(out, "]");

	dtNavMeshQuery* q = dtAllocNavMeshQuery();
	q->init(nav, 2048);
	std::vector<QueryPair> pairs;
	pickPairs(nav, 24, pairs);
	if (benchMode)
	{
		runBench(s, mesh, vox, cfg, bmin, bmax, q, pairs);
		if (strcmp(s.name, "dungeon_solo_watershed") == 0)
			crowdBench(s, nav->getParams());
	}
	for (size_t i = 0; i < sizeof(crowdScenarios) / sizeof(crowdScenarios[0]); ++i)
		if (strcmp(crowdScenarios[i].nav, s.name) == 0 && !benchMode)
			runCrowd(s, nav->getParams(), crowdScenarios[i], outDir);
	fprintf(out, ",\"queries\":");
	runQueries(q, pairs);

	if (s.tileSize > 0 && tiles.size() > 2)
	{
		// Remove a tile in the middle, query, then add it back and query again.
		const TileResult& rt = tiles[tiles.size() / 2];
		dtTileRef ref = nav->getTileRefAt(rt.tx, rt.ty, 0);
		unsigned char* data = 0;
		int dataSize = 0;
		nav->removeTile(ref, &data, &dataSize);
		fprintf(out, ",\"removedTile\":[%d,%d],\"queriesRemoved\":", rt.tx, rt.ty);
		runQueries(q, pairs);
		dtTileRef newRef = 0;
		nav->addTile(data, dataSize, 0, 0, &newRef);
		fprintf(out, ",\"readdedTileRef\":%u,\"queriesReadded\":", (unsigned)newRef);
		runQueries(q, pairs);
	}
	fprintf(out, "}\n");

	dtFreeNavMeshQuery(q);
	dtFreeNavMesh(nav);
	if (s.tileSize > 0)
		for (size_t i = 0; i < tiles.size(); ++i) dtFree(tiles[i].data);
}

int main(int argc, char** argv)
{
	if (argc < 3)
	{
		fprintf(stderr, "usage: harness <datadir> <outdir> [bench]\n");
		return 1;
	}
	const char* dataDir = argv[1];
	const char* outDir = argv[2];
	benchMode = argc > 3 && strcmp(argv[3], "bench") == 0;

	// name, input, kind, partition, tileSize, cs, ch, height, radius, climb, slope,
	// regionMin, regionMerge, edgeMaxLen, edgeMaxErr, nvp, detailDist, detailErr
	const Scenario scenarios[] = {
		{"dungeon_solo_watershed", "dungeon.obj", 0, PART_WATERSHED, 0, 0.3f, 0.2f, 2.0f, 0.6f, 0.9f, 45.0f, 8, 20, 12, 1.3f, 6, 6, 1},
		{"dungeon_solo_monotone", "dungeon.obj", 0, PART_MONOTONE, 0, 0.3f, 0.2f, 2.0f, 0.6f, 0.9f, 45.0f, 8, 20, 12, 1.3f, 6, 6, 1},
		{"dungeon_solo_layers", "dungeon.obj", 0, PART_LAYERS, 0, 0.3f, 0.2f, 2.0f, 0.6f, 0.9f, 45.0f, 8, 20, 12, 1.3f, 6, 6, 1},
		{"navtest_solo_watershed", "nav_test.obj", 0, PART_WATERSHED, 0, 0.3f, 0.2f, 2.0f, 0.6f, 0.9f, 45.0f, 8, 20, 12, 1.3f, 6, 6, 1},
		{"navtest_tiled_watershed", "nav_test.obj", 0, PART_WATERSHED, 48, 0.3f, 0.2f, 2.0f, 0.6f, 0.9f, 45.0f, 8, 20, 12, 1.3f, 6, 6, 1},
		{"voxel_tris_solo_watershed", "voxel.txt", 2, PART_WATERSHED, 0, 0.25f, 0.125f, 1.8f, 0.4f, 0.5f, 45.0f, 8, 20, 12, 1.3f, 6, 6, 1},
		{"voxel_spans_solo_watershed", "voxel.txt", 1, PART_WATERSHED, 0, 0.25f, 0.125f, 1.8f, 0.4f, 0.5f, 45.0f, 8, 20, 12, 1.3f, 6, 6, 1},
		{"voxel_spans_tiled_watershed", "voxel.txt", 1, PART_WATERSHED, 32, 0.25f, 0.125f, 1.8f, 0.4f, 0.5f, 45.0f, 8, 20, 12, 1.3f, 6, 6, 1},
		{"voxel_spans_tiled_monotone", "voxel.txt", 1, PART_MONOTONE, 32, 0.25f, 0.125f, 1.8f, 0.4f, 0.5f, 45.0f, 8, 20, 12, 1.3f, 6, 6, 1},
	};
	const int n = sizeof(scenarios) / sizeof(scenarios[0]);
	for (int i = 0; i < n; ++i)
	{
		if (benchMode && strcmp(scenarios[i].name, "dungeon_solo_watershed") != 0 &&
		    strcmp(scenarios[i].name, "navtest_tiled_watershed") != 0 &&
		    strcmp(scenarios[i].name, "voxel_spans_tiled_watershed") != 0)
			continue;
		std::string p = std::string(outDir) + "/" + scenarios[i].name + ".json";
		out = fopen(p.c_str(), "wb");
		if (!out) { fprintf(stderr, "cannot write %s\n", p.c_str()); return 1; }
		runScenario(scenarios[i], dataDir, outDir);
		fclose(out);
		fprintf(stderr, "wrote %s\n", p.c_str());
	}
	if (!benchMode)
		runAvoidanceCases(outDir);
	freePristine();
	return 0;
}
