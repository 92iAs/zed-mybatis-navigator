package com.example.service;

import com.example.mapper.FooMapper;

public class FooService {

    private FooMapper fooMapper;

    public void doWork() {
        fooMapper.page(null);
    }
}
