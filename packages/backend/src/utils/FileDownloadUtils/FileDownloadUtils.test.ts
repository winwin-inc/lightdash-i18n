import { Readable } from 'stream';
import {
    createContentDispositionHeader,
    dedupeZipEntryNames,
    processFieldsForExport,
    resolveExportTileName,
    sanitizeGenericFileName,
    streamJsonlData,
    stripCompactUnitHintsFromHeader,
} from './FileDownloadUtils';

describe('resolveExportTileName', () => {
    it('prefers the dashboard tile title over the chart name', () => {
        expect(
            resolveExportTileName('TOP15集团销售额同比', 'Copy of 市场份额'),
        ).toBe('TOP15集团销售额同比');
    });

    it('trims surrounding whitespace in the tile title', () => {
        expect(resolveExportTileName('  销售额  ', 'chart')).toBe('销售额');
    });

    it('falls back to the chart name when the title is blank or absent', () => {
        expect(resolveExportTileName(undefined, 'chart')).toBe('chart');
        expect(resolveExportTileName(null, 'chart')).toBe('chart');
        expect(resolveExportTileName('   ', 'chart')).toBe('chart');
        expect(resolveExportTileName('', 'chart')).toBe('chart');
    });
});

describe('FileDownloadUtils', () => {
    describe('stripCompactUnitHintsFromHeader', () => {
        it('should remove Chinese million unit hints', () => {
            expect(stripCompactUnitHintsFromHeader('本期销售额(M:百万)')).toBe(
                '本期销售额',
            );
            expect(
                stripCompactUnitHintsFromHeader('本期销售额（M:百万）'),
            ).toBe('本期销售额');
        });

        it('should remove other compact unit hints', () => {
            expect(stripCompactUnitHintsFromHeader('销量(K:千)')).toBe('销量');
            expect(stripCompactUnitHintsFromHeader('GMV(B:十亿)')).toBe('GMV');
        });

        it('should leave headers without unit hints unchanged', () => {
            expect(stripCompactUnitHintsFromHeader('销售额')).toBe('销售额');
            expect(stripCompactUnitHintsFromHeader('Data (2024)')).toBe(
                'Data (2024)',
            );
        });
    });

    describe('processFieldsForExport', () => {
        const fields = {
            sales: {
                name: 'sales',
                label: '本期销售额',
                table: 't',
                tableLabel: 't',
                sql: '${TABLE}.sales',
                hidden: false,
                fieldType: 'metric' as const,
                type: 'number' as const,
            },
        };

        it('should strip compact unit hints from headers when onlyRaw is true', () => {
            const { headers } = processFieldsForExport(fields as never, {
                onlyRaw: true,
                customLabels: {
                    sales: '本期销售额(M:百万)',
                },
            });

            expect(headers).toEqual(['本期销售额']);
        });

        it('should keep compact unit hints when onlyRaw is false', () => {
            const { headers } = processFieldsForExport(fields as never, {
                onlyRaw: false,
                customLabels: {
                    sales: '本期销售额(M:百万)',
                },
            });

            expect(headers).toEqual(['本期销售额(M:百万)']);
        });

        describe('show table names vs custom labels', () => {
            // Custom label saved while "show table names" was on, leaking the
            // `<tableLabel> ` prefix into export files.
            const prefixedFields = {
                weighted: {
                    name: 'weighted',
                    label: '加权铺货同比',
                    table: 't',
                    tableLabel: '康师傅报表1_品类总览',
                    sql: '${TABLE}.weighted',
                    hidden: false,
                    fieldType: 'metric' as const,
                    type: 'number' as const,
                },
            };

            it('strips the table-name prefix from custom labels when showTableNames is false', () => {
                const { headers } = processFieldsForExport(
                    prefixedFields as never,
                    {
                        showTableNames: false,
                        customLabels: {
                            weighted: '康师傅报表1_品类总览 加权铺货同比',
                        },
                    },
                );

                expect(headers).toEqual(['加权铺货同比']);
            });

            it('keeps the table-name prefix in custom labels when showTableNames is true', () => {
                const { headers } = processFieldsForExport(
                    prefixedFields as never,
                    {
                        showTableNames: true,
                        customLabels: {
                            weighted: '康师傅报表1_品类总览 加权铺货同比',
                        },
                    },
                );

                expect(headers).toEqual(['康师傅报表1_品类总览 加权铺货同比']);
            });

            it('falls back to the field label without table name when showTableNames is false and no custom label', () => {
                const { headers } = processFieldsForExport(
                    prefixedFields as never,
                    {
                        showTableNames: false,
                    },
                );

                expect(headers).toEqual(['加权铺货同比']);
            });

            it('falls back to "tableLabel label" when showTableNames is true and no custom label', () => {
                const { headers } = processFieldsForExport(
                    prefixedFields as never,
                    {
                        showTableNames: true,
                    },
                );

                expect(headers).toEqual(['康师傅报表1_品类总览 加权铺货同比']);
            });

            it('keeps custom labels of table calculations (non-field items) as-is', () => {
                const fieldsWithTableCalc = {
                    ...prefixedFields,
                    calc: {
                        name: 'calc',
                        displayName: '计算列',
                        sql: '$weighted * 2',
                    },
                };
                const { headers } = processFieldsForExport(
                    fieldsWithTableCalc as never,
                    {
                        showTableNames: false,
                        customLabels: {
                            calc: '自定义计算列名',
                        },
                    },
                );

                expect(headers).toEqual(['加权铺货同比', '自定义计算列名']);
            });
        });
    });

    describe('sanitizeGenericFileName', () => {
        // Test cases as data arrays for faster execution
        const preserveTestCases = [
            ['美しいチャート', '美しいチャート', 'Japanese characters'],
            ['Données français', 'Données français', 'French characters'],
            ['Sales Report 2024', 'Sales Report 2024', 'spaces'],
            ['MyReport', 'MyReport', 'mixed case'],
            [
                'Sales-Report_Final',
                'Sales-Report_Final',
                'hyphens and underscores',
            ],
            ['Data (2024)', 'Data (2024)', 'parentheses'],
            ['Report.v1', 'Report.v1', 'dots'],
            ['Report123', 'Report123', 'numbers'],
            ['Sales Report 📊 2024', 'Sales Report 📊 2024', 'emoji'],
        ];

        const unsafeCharTestCases = [
            ['Q1/Q2 Report', 'Q1_Q2 Report', 'forward slash'],
            ['Data\\Export', 'Data_Export', 'backslash'],
            ['Report: Summary', 'Report_ Summary', 'colon'],
            ['Data*Export', 'Data_Export', 'asterisk'],
            ['What?', 'What_', 'question mark'],
            ['The "Best" Report', 'The _Best_ Report', 'quotes'],
            ['Data<Export>', 'Data_Export_', 'angle brackets'],
            ['Data|Export', 'Data_Export', 'pipe'],
        ];

        const controlCharTestCases = [
            ['Report\x00Test', 'ReportTest', 'null character'],
            ['Report\tTest', 'ReportTest', 'tab character'],
            ['Report\nTest', 'ReportTest', 'newline'],
            ['Report\r\nTest', 'ReportTest', 'CRLF'],
            ['Report\x7FTest', 'ReportTest', 'DEL character'],
        ];

        const trimTestCases = [
            ['   Report', 'Report', 'leading spaces'],
            ['Report   ', 'Report', 'trailing spaces'],
            ['...Report', 'Report', 'leading dots'],
            ['Report...', 'Report', 'trailing dots'],
            [' . Report . ', 'Report', 'mixed leading/trailing'],
        ];

        it.each(preserveTestCases)(
            'should preserve %s (%s)',
            (input, expected) => {
                expect(sanitizeGenericFileName(input)).toBe(expected);
            },
        );

        it.each(unsafeCharTestCases)(
            'should replace %s (%s)',
            (input, expected) => {
                expect(sanitizeGenericFileName(input)).toBe(expected);
            },
        );

        it.each(controlCharTestCases)(
            'should remove %s (%s)',
            (input, expected) => {
                expect(sanitizeGenericFileName(input)).toBe(expected);
            },
        );

        it.each(trimTestCases)('should trim %s (%s)', (input, expected) => {
            expect(sanitizeGenericFileName(input)).toBe(expected);
        });

        it('handles multiple scenarios in batch', () => {
            // Group related assertions to reduce test overhead
            expect(
                sanitizeGenericFileName('Report: Q1/Q2 Analysis "Data"'),
            ).toBe('Report_ Q1_Q2 Analysis _Data_');
            expect(sanitizeGenericFileName('Data___Export')).toBe(
                'Data_Export',
            );
            expect(sanitizeGenericFileName('Data//\\\\Export')).toBe(
                'Data_Export',
            );
            expect(sanitizeGenericFileName('')).toBe('download');
            expect(sanitizeGenericFileName('//\\\\')).toBe('_');
            expect(sanitizeGenericFileName('***')).toBe('_');
            expect(sanitizeGenericFileName('   ...')).toBe('download');
        });

        it('handles real-world complex examples', () => {
            expect(sanitizeGenericFileName('美しいチャート: Q1/Q2 分析')).toBe(
                '美しいチャート_ Q1_Q2 分析',
            );
            expect(
                sanitizeGenericFileName('Données "françaises": Q1\\Q2'),
            ).toBe('Données _françaises_ Q1_Q2');
            expect(
                sanitizeGenericFileName('Johnson & Johnson: Q1 Report (Final)'),
            ).toBe('Johnson & Johnson_ Q1 Report (Final)');

            // Test very long filename
            const longName = 'a'.repeat(300);
            expect(sanitizeGenericFileName(longName)).toBe(longName);
        });
    });

    describe('createContentDispositionHeader', () => {
        const unicodeTestCases = [
            [
                '美しいチャート.csv',
                '.csv',
                '%E7%BE%8E%E3%81%97%E3%81%84%E3%83%81%E3%83%A3%E3%83%BC%E3%83%88.csv',
                'Japanese',
            ],
            [
                'Report 美しい.csv',
                'Report.csv',
                'Report%20%E7%BE%8E%E3%81%97%E3%81%84.csv',
                'mixed ASCII/Unicode',
            ],
            ['données.csv', 'donnes.csv', 'donn%C3%A9es.csv', 'French'],
            ['Sales 📊.csv', 'Sales.csv', 'Sales%20%F0%9F%93%8A.csv', 'emoji'],
        ];

        it('handles basic functionality', () => {
            expect(createContentDispositionHeader('report.csv')).toBe(
                'attachment; filename="report.csv"; filename*=UTF-8\'\'report.csv',
            );

            expect(createContentDispositionHeader('report: data.csv')).toBe(
                'attachment; filename="report_ data.csv"; filename*=UTF-8\'\'report_%20data.csv',
            );
        });

        it.each(unicodeTestCases)(
            'handles %s (%s)',
            (input, expectedFallback, expectedEncoded) => {
                const result = createContentDispositionHeader(input);
                expect(result).toContain(`filename="${expectedFallback}"`);
                expect(result).toContain(`filename*=UTF-8''${expectedEncoded}`);
            },
        );

        it('handles ASCII fallback scenarios', () => {
            const result1 =
                createContentDispositionHeader('美しいチャート Report.csv');
            expect(result1).toContain('filename="Report.csv"'); // Japanese removed, space normalized
            expect(result1).toContain(
                "filename*=UTF-8''%E7%BE%8E%E3%81%97%E3%81%84%E3%83%81%E3%83%A3%E3%83%BC%E3%83%88%20Report.csv",
            );

            const result2 =
                createContentDispositionHeader('美しいチャート.csv');
            expect(result2).toContain('filename=".csv"'); // Only extension remains
        });

        it('handles sanitization and encoding together', () => {
            const result1 = createContentDispositionHeader('美しい: Q1/Q2.csv');
            expect(result1).toContain('filename="_ Q1_Q2.csv"');
            expect(result1).toContain(
                "filename*=UTF-8''%E7%BE%8E%E3%81%97%E3%81%84_%20Q1_Q2.csv",
            );

            const result2 = createContentDispositionHeader(
                'Données "françaises": Q1\\Q2 📊.xlsx',
            );
            expect(result2).toContain(
                'filename="Donnes _franaises_ Q1_Q2.xlsx"',
            );
            expect(result2).toContain(
                "filename*=UTF-8''Donn%C3%A9es%20_fran%C3%A7aises_%20Q1_Q2%20%F0%9F%93%8A.xlsx",
            );
        });

        it('handles edge cases and RFC 5987 compliance', () => {
            // Edge cases
            expect(createContentDispositionHeader('')).toBe(
                'attachment; filename="download"; filename*=UTF-8\'\'download',
            );
            expect(createContentDispositionHeader('//\\\\')).toBe(
                'attachment; filename="_"; filename*=UTF-8\'\'_',
            );

            // RFC 5987 format compliance
            const result = createContentDispositionHeader('test.csv');
            expect(result).toMatch(
                /^attachment; filename="[^"]*"; filename\*=UTF-8''[^;]*$/,
            );

            // Proper encoding
            expect(createContentDispositionHeader('test file.csv')).toContain(
                "filename*=UTF-8''test%20file.csv",
            );
            expect(createContentDispositionHeader('test&file.csv')).toContain(
                "filename*=UTF-8''test%26file.csv",
            );
        });
    });

    describe('integration between functions', () => {
        it('should work together for complex filenames', () => {
            const originalFilename =
                '美しいチャート: "Q1/Q2" Analysis (Final).xlsx';

            // Test sanitization
            const sanitized = sanitizeGenericFileName(originalFilename);
            expect(sanitized).toBe(
                '美しいチャート_ _Q1_Q2_ Analysis (Final).xlsx',
            );

            // Test full header creation
            const header = createContentDispositionHeader(originalFilename);
            expect(header).toContain(
                'filename="_ _Q1_Q2_ Analysis (Final).xlsx"',
            ); // ASCII fallback
            expect(header).toContain(
                "filename*=UTF-8''%E7%BE%8E%E3%81%97%E3%81%84%E3%83%81%E3%83%A3%E3%83%BC%E3%83%88_%20_Q1_Q2_%20Analysis%20(Final).xlsx",
            );
        });

        it('should handle edge case where sanitization results in empty string', () => {
            const header = createContentDispositionHeader('///\\\\\\');
            expect(header).toBe(
                'attachment; filename="_"; filename*=UTF-8\'\'_',
            );
        });
    });

    describe('streamJsonlData', () => {
        const buildJsonl = (rows: number) =>
            `${Array.from({ length: rows }, (_, i) =>
                JSON.stringify({ i }),
            ).join('\n')}\n`;

        /**
         * `lineReader.close()` only stops reading. Without releasing the source the
         * S3 download stays half-open until the request timeout, so every truncated
         * export leaks one connection.
         */
        it('releases the source stream when maxLines truncates the read', async () => {
            const readStream = Readable.from([Buffer.from(buildJsonl(100))]);

            const { results, truncated } = await streamJsonlData<
                Record<string, unknown>
            >({
                readStream,
                maxLines: 2,
                onRow: (row) => row,
            });

            expect(truncated).toBe(true);
            expect(results).toHaveLength(2);
            expect(readStream.destroyed).toBe(true);
        });

        it('releases the source stream after a complete read', async () => {
            const readStream = Readable.from([Buffer.from(buildJsonl(3))]);

            const { results, truncated } = await streamJsonlData<
                Record<string, unknown>
            >({
                readStream,
                maxLines: 10,
                onRow: (row) => row,
            });

            expect(truncated).toBe(false);
            expect(results).toHaveLength(3);
            expect(readStream.destroyed).toBe(true);
        });
    });
});

describe('dedupeZipEntryNames', () => {
    it('keeps the original casing and appends suffixes for duplicates', () => {
        expect(
            dedupeZipEntryNames(['Sales', 'Sales', 'Sales'], 'xlsx'),
        ).toEqual(['Sales.xlsx', 'Sales_2.xlsx', 'Sales_3.xlsx']);
    });

    it('de-duplicates case-insensitively, matching extractor behaviour', () => {
        expect(dedupeZipEntryNames(['Sales', 'sales'], 'xlsx')).toEqual([
            'Sales.xlsx',
            'sales_2.xlsx',
        ]);
    });

    it('sanitizes path separators and empty names', () => {
        expect(dedupeZipEntryNames(['a/b:c', ''], 'xlsx')).toEqual([
            'a_b_c.xlsx',
            'download.xlsx',
        ]);
    });
});
