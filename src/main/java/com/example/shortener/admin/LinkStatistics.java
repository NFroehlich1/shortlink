package com.example.shortener.admin;

/** Each short link belongs to exactly one status at the time of the database query. */
record LinkStatistics(long active, long expired, long deleted) {}
